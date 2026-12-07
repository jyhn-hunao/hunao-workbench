// 渲染分区 · webai（2026-12-07 · 超线拆分）
//
// 本组面板：无（顶栏网页版 AI 浮动窗）
// 从 renderers.js 整段切出，块内实现一行未改；加载顺序见 index.html。
//
/* global expandedStateOf, el, resolveEmbedUA, wbWarn */
// ===== 顶栏「网页版 AI」：五个官方小图标 + 点开的浮动窗口（2026-09-20 第四波 / 第五波补 DeepSeek）=====
// 用户原话：「把这四个网页版内置到 gui 窗口最顶上，淋雨家的工作台字段后面，用一个个官方小图标
// 显示，点击就可以出来一个窗口，保证快速响应」。
//
// ★为什么整段都在这里、一行 index.html 都不改★
//   1) index.html 是外壳，改它要**重启 GUI**；本文件点「⟳」就重新执行 ⇒ 加顶栏元素必须放这儿；
//   2) 图标必须是**官方**的：`scripts\fetch-webai-icons.mjs` 从各家官网抓 favicon 落到
//      `renderer\assets\webai\`（不是手画 SVG），抓不到时按钮退回"名字首字"，不会出现破图；
//   3) ★快★ = **预热**：启动后错峰把网页各建一个 <webview> 先加载好（不显示），
//      点图标只是"把已经加载好的窗口挪出来" ⇒ 打开是瞬时的，不是每次重新联网。
//      代价是每个预热过的页面各占一份常驻内存；不想要就在各自窗口的工具栏里点「⏏ 释放」
//      （下次点开重新加载）。站点表里标了 `noWarm` 的站不进预热队列 —— 点开时才加载。
//
// 宿主侧没有任何配套改动（不开新 BrowserWindow、不加新 IPC）：webview 的 partition 不需要主进程
// 白名单，登录态默认落在各自的 `persist:webai-<key>` 分区里，互不串味、也不会污染对话那条链路。
// ★唯一的例外是 deepseek★：它在站点表里显式写了 `partition`，**和自我复盘场景左下角那个 DeepSeek
//   面板共用同一个分区**（`persist:embed-sr-site-bl`；embed 面板的分区规则 = `persist:embed-<面板id>`，
//   见本文件 renderers.embed）⇒ 两边同一份 cookie、同一个登录态，「联通」不是两套各登一次。
// ⚠ 已知限制（主进程的既有策略，不是本功能的 bug）：这几个站点里 `window.open` 弹出来的
//   第三方登录小窗会被统一丢给系统默认浏览器（main.js 的 setWindowOpenHandler）⇒ 扫码/授权类
//   登录建议直接在系统浏览器里登完，本窗口用账号密码登录没问题。
// 站点表字段：key/name/icon/fallback/url 必填；另有两个可选开关 ——
//   partition：覆盖默认的 `persist:webai-<key>`（**只在"要跟别的面板共用登录态"时才写**）；
//   noWarm   ：不参加启动预热（点开时才建 webview，省一份常驻 guest 内存）；
//   userAgent：'chrome' = 换成纯 Chrome UA（站点认 Electron 就会盖一层「使用环境异常」弹窗）。
// ⚠ deepseek 这一项**故意**用 `persist:embed-sr-site-bl`：它和自我复盘场景（scenarios\self-review.json）
//   下排整行那个 DeepSeek 面板（面板 id `sr-site-bl`，同一个 chat.deepseek.com）**是同一个 webview 分区**
//   ⇒ 登录态/会话完全**联通**：在场景面板里登录过，顶栏点开就是登录好的，反过来也一样。
//   不是"两套各登一次"；也别把这个分区名改掉 —— 改了两边同时掉登录。
var WEB_AI = [
  { key: 'deepseek', name: 'DeepSeek', icon: 'assets/webai/deepseek.png', fallback: 'D',
    url: 'https://chat.deepseek.com/', partition: 'persist:embed-sr-site-bl',
    userAgent: 'chrome', noWarm: true,
    tip: '与自我复盘场景的 DeepSeek 面板共用登录态（同一个 webview 分区）' },
  { key: 'doubao', name: '豆包', icon: 'assets/webai/doubao.png', fallback: '豆',
    url: 'https://www.doubao.com/chat/' },
  { key: 'tongyi', name: '通义千问', icon: 'assets/webai/tongyi.png', fallback: '通',
    url: 'https://tongyi.aliyun.com/qianwen/' },
  { key: 'chatglm', name: '智谱清言', icon: 'assets/webai/chatglm.png', fallback: '智',
    url: 'https://chatglm.cn/main/alltoolsdetail' },
  { key: 'kimi', name: 'Kimi', icon: 'assets/webai/kimi.png', fallback: 'K',
    url: 'https://www.kimi.com/' },
  // ---- SnowLuma 桥接控制台（2026-11-13）----
  // 本机服务（不是外网站点）：QQ 个人号协议端的 WebUI，端口跟 外壳\data\桥接.json 走（默认 5099）。
  // **hidden: true** ⇒ 不进顶栏那排图标。2026-11-17 起主入口改成「社交」场景的 `sl-console`
  //   embed 面板（「打开桥接 / 打开控制台」按钮都改成开 window.openSnowLumaConsole 弹窗，2026-11-25）；
  //   这条保留作备用入口（直接开浮动窗口时还能用）。分区与面板共用 `persist:webai-snowluma`。
  // noWarm ⇒ 不预热：壳刚起时 SnowLuma 可能还在拉起来，预热只会请求到一个"拒绝连接"。
  // 同一个 webview 分区 `persist:webai-snowluma` ⇒ 登录一次，之后点开就是登录好的。
  { key: 'snowluma', name: 'SnowLuma 桥接', icon: 'assets/webai/snowluma.png', fallback: 'S',
    url: 'http://127.0.0.1:5099/', noWarm: true, hidden: true,
    tip: 'QQ 个人号桥接控制台（本机 5099，随工作台启动）' },
  // ---- 模型平台控制台（2026-12-03）----
  // 入口：顶栏「工具」弹窗 + 底部余额悬浮卡；hidden ⇒ 不占顶栏图标位，noWarm ⇒ 用到才加载。
  // 登录态落在各自 persist:webai-<key> 分区，与对话那条链路隔离；首次登录后可长期复用。
  { key: 'ds-platform', name: 'DeepSeek 开放平台', icon: 'assets/webai/deepseek.png', fallback: 'D',
    url: 'https://platform.deepseek.com/usage', userAgent: 'chrome', noWarm: true, hidden: true,
    tip: '余额 / 充值 / API 密钥' },
  { key: 'qwen-console', name: '千问 AI 平台', icon: 'assets/webai/tongyi.png', fallback: '千',
    url: 'https://platform.qianwenai.com/home/billing/overview', userAgent: 'chrome', noWarm: true, hidden: true,
    tip: '余额 / 充值 / API Key' },
  { key: 'ark-console', name: '火山方舟控制台', icon: 'assets/webai/doubao.png', fallback: '火',
    url: 'https://console.volcengine.com/ark', userAgent: 'chrome', noWarm: true, hidden: true,
    tip: '接入 / 充值 / 余额 / API Key' },
];

// ★状态为什么挂在 window 上★ ⟳ 会**重新求值本文件**却**不重建 DOM**（同一个页面上下文）：
// 状态若只放在 `var webAiWins = {}` 里，点一次「⟳」就会被清空，而旧的窗口 div 与那只正在跑的
// webview 还留在页面上 ⇒ 再预热一遍就多出一整套窗口（两只会互相盖住，肉眼很难发现）。
// 所以状态存 window.__kunWebAi（和 __kunFixOn / __kunWideTimer 是同一个套路）。
var WEB_AI_ST = window.__kunWebAi || (window.__kunWebAi = { wins: {}, layer: null, z: 2400, warmed: false });
var webAiWins = WEB_AI_ST.wins;   // 别名：下面所有代码照旧用这个名字

// ⟳ 之后把页面上**已经存在**的窗口认领回来（不重建、不重复挂 webview）
function webAiAdopt() {
  try {
    const layer = document.querySelector('.webai-layer');
    if (layer) WEB_AI_ST.layer = layer;
    Array.prototype.forEach.call(document.querySelectorAll('.webai-win'), function (el) {
      const key = el.dataset.key;
      if (!key || WEB_AI_ST.wins[key]) return;
      const site = WEB_AI.filter(function (s) { return s.key === key; })[0];
      if (!site) return;
      WEB_AI_ST.wins[key] = {
        el: el, wv: el.querySelector('webview'), mask: el.querySelector('.webai-mask'),
        host: el.querySelector('.webai-host'), key: key, site: site,
      };
    });
  } catch (e) { wbWarn(e) }
}

// 每个站点的窗口几何记在 localStorage：拖过/拉过大小，下次点开还在原地
function webAiGeom(key, idx) {
  try {
    const raw = localStorage.getItem('app.webai.geom.' + key);
    if (raw) {
      const g = JSON.parse(raw);
      if (g && g.w > 200 && g.h > 150) return g;
    }
  } catch (e) { wbWarn(e) }
  const w = Math.min(980, Math.max(420, Math.round((window.innerWidth || 1400) * 0.56)));
  const h = Math.min(760, Math.max(360, Math.round((window.innerHeight || 900) * 0.78)));
  const x = Math.max(12, Math.round(((window.innerWidth || 1400) - w) / 2) + idx * 26);
  const y = Math.max(46, Math.round(((window.innerHeight || 900) - h) / 2) + idx * 22);
  return { x: x, y: y, w: w, h: h };
}
function webAiRecordGeometry(key) {
  const o = webAiWins[key];
  if (!o || !o.el) return;
  try {
    const r = o.el.getBoundingClientRect();
    if (r.width > 200) {
      localStorage.setItem('app.webai.geom.' + key, JSON.stringify({
        x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height),
      }));
    }
  } catch (e) { wbWarn(e) }
}
function webAiSetStatus(key, st) {
  const o = webAiWins[key];
  if (o && o.btn) o.btn.dataset.st = st;
}

// 建（或复用）一个站点的窗口 + 它的 <webview>；mode: 'warm' 只加载不显示，'show' 顺带摊出来
function webAiEnsure(key, mode) {
  const site = WEB_AI.filter(function (s) { return s.key === key; })[0];
  if (!site) return null;
  let o = webAiWins[key];
  if (!o) webAiAdopt();
  o = webAiWins[key];
  if (!o) {
    if (!WEB_AI_ST.layer) {
      WEB_AI_ST.layer = document.createElement('div');
      WEB_AI_ST.layer.className = 'webai-layer';
      document.body.appendChild(WEB_AI_ST.layer);
    }
    const idx = WEB_AI.map(function (s) { return s.key; }).indexOf(key);
    const g = webAiGeom(key, idx);
    const el = document.createElement('div');
    el.className = 'webai-win warm';
    el.dataset.key = key;
    el.style.left = g.x + 'px';
    el.style.top = g.y + 'px';
    el.style.width = g.w + 'px';
    el.style.height = g.h + 'px';
    el.style.zIndex = String(++WEB_AI_ST.z);

    // 标题栏顺序 = 图标 · 名字 · 当前网址 · 空白 · 工具按钮（一次append到位，不做插入挪动）
    const head = document.createElement('div');
    head.className = 'webai-head';
    const ico = document.createElement('img');
    ico.src = site.icon; ico.alt = '';
    ico.onerror = function () { try { this.style.display = 'none'; } catch (e) { wbWarn(e) } };
    const title = document.createElement('span');
    title.className = 'webai-title'; title.textContent = site.name;
    const host = document.createElement('span');
    host.className = 'webai-host'; host.textContent = new URL(site.url).host;
    const spacer = document.createElement('span');
    spacer.className = 'webai-spacer';
    const mkTb = function (act, label, tip, cls) {
      const b = document.createElement('button');
      b.className = 'webai-tb' + (cls ? ' ' + cls : '');
      b.dataset.act = act;
      b.textContent = label;
      b.title = tip;
      b.setAttribute('aria-label', tip);
      return b;
    };
    const bBack = mkTb('back', '‹', '后退');
    const bFwd = mkTb('fwd', '›', '前进');
    const bRel = mkTb('reload', '⟳', '重新加载这个页面');
    // 「只留标题栏（▁）」按钮已按用户要求去掉（2026-09-23：留着没用还占位）。功能本体还在：
    // 7802 行 act==='mini' 的分支与 7864 行的 classList.remove('mini') 都保留 —— 万一有窗口停在 mini 态，
    // 重开该窗口会自动恢复成正常高度，不会卡死。
    const bFree = mkTb('free', '⏏', '释放内存：关掉网页本身，下次点开重新加载');
    const bOpen = mkTb('open', '↗', '用系统默认浏览器打开（登录/扫码建议走这里）');
    const bClose = mkTb('close', '✕', '关掉这个窗口（网页留着，下次点开秒开）', 'close');
    [ico, title, host, spacer, bBack, bFwd, bRel, bFree, bOpen, bClose].forEach(function (n) { head.appendChild(n); });

    const body = document.createElement('div');
    body.className = 'webai-body';
    const wv = document.createElement('webview');
    // 站点表给了 partition 就用它（deepseek 与自我复盘面板共用 ⇒ 登录态联通）；没给才按 key 各建一个
    wv.setAttribute('partition', site.partition || ('persist:webai-' + key));
    // UA 也必须在首次导航前设好（加载后再改要重载才生效）；没写 userAgent 的站点一个字都不动
    const ua = resolveEmbedUA(site.userAgent);
    if (ua) wv.setAttribute('useragent', ua);
    wv.setAttribute('allowpopups', '');
    // 2026-10-17 按 dg-dsh 派单：**不再关掉后台节流**（实测闲置 14 个隐藏面板全速跑 ≈1.12 核 / 5.2 GB）。
  //   删掉 backgroundThrottling=no ⇒ 交给 Electron 默认：前台那个不节流、隐藏的自动节流（定时器 1 Hz、不重绘）。
    wv.setAttribute('src', site.url);
    body.appendChild(wv);

    const mask = document.createElement('div');
    mask.className = 'webai-mask';
    mask.innerHTML = '<div class="webai-spin"></div><div class="webai-mask-t">正在加载 ' + site.name + ' …</div>';
    body.appendChild(mask);

    el.appendChild(head);
    el.appendChild(body);
    WEB_AI_ST.layer.appendChild(el);

    o = webAiWins[key] = { el: el, wv: wv, mask: mask, host: host, key: key, site: site };
    o.btn = document.querySelector('.webai-btn[data-key="' + key + '"]');
    webAiSetStatus(key, 'loading');
    webAiBindWindow(o);
    webAiBindWebview(o);      // ★必须绑★：状态点变绿、遮罩撤掉、加载失败出"重试"全靠这几个事件
  } else if (!o.wv) {
    // 释放过：重新挂一只 webview（同一分区 ⇒ 登录态还在）
    webAiRebuildGuest(o);
  }
  if (mode === 'show') webAiShow(key);
  return o;
}

// 释放后重建 guest（保留窗口外壳与几何）
function webAiRebuildGuest(o) {
  const wv = document.createElement('webview');
  // ★必须和首次创建用同一个表达式★：否则"⏏ 释放 → 再点开"会重建到另一个分区，deepseek 的登录态就丢了
  wv.setAttribute('partition', (o.site && o.site.partition) || ('persist:webai-' + o.key));
  const ua = resolveEmbedUA(o.site && o.site.userAgent);
  if (ua) wv.setAttribute('useragent', ua);
  wv.setAttribute('allowpopups', '');
  // 2026-10-17 按 dg-dsh 派单：**不再关掉后台节流**（实测闲置 14 个隐藏面板全速跑 ≈1.12 核 / 5.2 GB）。
  //   删掉 backgroundThrottling=no ⇒ 交给 Electron 默认：前台那个不节流、隐藏的自动节流（定时器 1 Hz、不重绘）。
  wv.setAttribute('src', o.site.url);
  o.wv = wv;
  o.el.querySelector('.webai-body').insertBefore(wv, o.mask);
  webAiBindWebview(o);
  webAiSetStatus(o.key, 'loading');
  o.mask.style.display = '';
  o.mask.innerHTML = '<div class="webai-spin"></div><div class="webai-mask-t">正在加载 ' + o.site.name + ' …</div>';
}

function webAiBindWebview(o) {
  const wv = o.wv;
  if (!wv || !wv.addEventListener) return;
  const done = function () {
    webAiSetStatus(o.key, 'ready');
    if (o.mask) o.mask.style.display = 'none';
    webAiSyncNav(o);
  };
  wv.addEventListener('did-stop-loading', done);
  wv.addEventListener('did-fail-load', function (e) {
    if (e && e.errorCode === -3) return;                 // -3 = ERR_ABORTED（同页跳转/被取消），不是失败
    webAiSetStatus(o.key, 'fail');
    if (o.mask) {
      o.mask.style.display = '';
      o.mask.innerHTML = '<div class="webai-err">打不开：' + String((e && (e.errorDescription || e.errorCode)) || '未知错误') +
        '</div><div class="webai-act" data-act="retry">点这里重试</div>' +
        '<div class="webai-act" data-act="open">改用系统浏览器打开</div>';
    }
  });
  wv.addEventListener('did-navigate', function (e) { if (e && e.url) webAiSetHost(o, e.url); });
  wv.addEventListener('did-navigate-in-page', function (e) { if (e && e.url) webAiSetHost(o, e.url); });
  wv.addEventListener('page-title-updated', function (e) {
    try { o.el.querySelector('.webai-title').textContent = o.site.name + (e && e.title ? ' · ' + String(e.title).slice(0, 28) : ''); } catch (err) { wbWarn(err) }
  });
  wv.addEventListener('did-start-loading', function () { webAiSetStatus(o.key, 'loading'); });
}
function webAiSetHost(o, url) {
  try { o.host.textContent = new URL(url).host; } catch (e) { wbWarn(e) }
}
function webAiSyncNav(o) {
  try {
    const q = function (a) { return o.el.querySelector('.webai-tb[data-act="' + a + '"]'); };
    const bb = q('back'), bf = q('fwd');
    if (bb) bb.disabled = !(o.wv && o.wv.canGoBack && o.wv.canGoBack());
    if (bf) bf.disabled = !(o.wv && o.wv.canGoForward && o.wv.canGoForward());
  } catch (e) { wbWarn(e) }
}

function webAiBindWindow(o) {
  const el = o.el;
  // ① 拖标题栏挪窗口（不能用 app-region: drag —— 那是拖**整个应用窗口**，不是拖这个 div）
  const head = el.querySelector('.webai-head');
  let drag = null;
  head.addEventListener('mousedown', function (e) {
    if (e.target.closest && e.target.closest('.webai-tb')) return;      // 点按钮不算拖
    const r = el.getBoundingClientRect();
    drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, w: r.width, h: r.height };
    webAiRaise(o);
    e.preventDefault();
  });
  window.addEventListener('mousemove', function (e) {
    if (!drag) return;
    const x = Math.min(Math.max(-drag.w + 120, e.clientX - drag.dx), window.innerWidth - 90);
    const y = Math.min(Math.max(0, e.clientY - drag.dy), window.innerHeight - 34);
    el.style.left = Math.round(x) + 'px';
    el.style.top = Math.round(y) + 'px';
  });
  window.addEventListener('mouseup', function () {
    if (!drag) return;
    drag = null;
    webAiRecordGeometry(o.key);
  });
  // ② 工具栏
  head.addEventListener('click', function (e) {
    const b = e.target.closest && e.target.closest('.webai-tb');
    if (!b) { webAiRaise(o); return; }
    const act = b.dataset.act;
    try {
      if (act === 'back') o.wv.goBack();
      else if (act === 'fwd') o.wv.goForward();
      else if (act === 'reload') { o.mask.style.display = ''; o.wv.reload(); webAiSetStatus(o.key, 'loading'); }
      else if (act === 'mini') { el.classList.toggle('mini'); b.textContent = el.classList.contains('mini') ? '▔' : '▁'; webAiRecordGeometry(o.key); }
      else if (act === 'free') webAiFree(o);
      else if (act === 'open') webAiOpenExternal(o.key);
      else if (act === 'close') webAiHide(o.key);
    } catch (err) { wbWarn(err) }
  });
  // ③ 遮罩里的"重试 / 用浏览器打开"
  el.querySelector('.webai-body').addEventListener('click', function (e) {
    const a = e.target.closest && e.target.closest('.webai-act');
    if (!a) return;
    if (a.dataset.act === 'retry') {
      o.mask.style.display = '';
      o.mask.innerHTML = '<div class="webai-spin"></div><div class="webai-mask-t">正在加载 ' + o.site.name + ' …</div>';
      webAiSetStatus(o.key, 'loading');
      try { o.wv.loadURL ? o.wv.loadURL(o.site.url) : (o.wv.src = o.site.url); } catch (err) { o.wv.setAttribute('src', o.site.url); }
    } else if (a.dataset.act === 'open') webAiOpenExternal(o.key);
  });
  // ④ 鼠标按在窗口任何地方都把它抬到最前（多窗口叠着时符合直觉）
  el.addEventListener('mousedown', function () { webAiRaise(o); }, true);
  // ⑤ 拉过右下角大小 → 记下来（resize 是 CSS 的，没有事件，用 ResizeObserver）
  try {
    if (window.ResizeObserver) {
      const ro = new ResizeObserver(function () { webAiRecordGeometry(o.key); });
      ro.observe(el);
      o.ro = ro;
    }
  } catch (e) { wbWarn(e) }
}

function webAiRaise(o) {
  try {
    o.el.style.zIndex = String(++WEB_AI_ST.z);
    webAiMarkOn();
  } catch (e) { wbWarn(e) }
}
function webAiOpenExternal(key) {
  const site = WEB_AI.filter(function (s) { return s.key === key; })[0];
  let url = site ? site.url : '';
  try { const o = webAiWins[key]; if (o && o.wv && o.wv.getURL) url = o.wv.getURL() || url; } catch (e) { wbWarn(e) }
  try {
    if (window.app && typeof window.app.openExternal === 'function') { window.app.openExternal(url); return; }
  } catch (e) { wbWarn(e) }
  try { window.open(url, '_blank'); } catch (e) { wbWarn(e) }
}
function webAiFree(o) {
  try {
    if (o.ro) { o.ro.disconnect(); o.ro = null; }
    if (o.wv) {
      try { o.wv.stop(); } catch (e) { wbWarn(e) }
      try { o.wv.remove(); } catch (e) { const p = o.wv.parentNode; if (p) p.removeChild(o.wv); }
      o.wv = null;
    }
    webAiSetStatus(o.key, 'none');
    o.mask.style.display = '';
    o.mask.innerHTML = '<div class="webai-mask-t">已释放内存</div>' +
      '<div class="webai-act" data-act="retry">点这里重新加载</div>' +
      '<div class="webai-act" data-act="open">改用系统浏览器打开</div>';
  } catch (e) { wbWarn(e) }
}
function webAiShow(key) {
  const o = webAiEnsure(key, '');
  if (!o) return;
  o.el.classList.remove('warm', 'mini');
  const mb = o.el.querySelector('.webai-tb[data-act="mini"]');
  if (mb) mb.textContent = '▁';
  webAiRaise(o);
  // 不做"开一个就收别的"：五个窗口互相独立（豆包和 Kimi 可以并排摆着看），
  // 每个图标只管自己那扇窗；要收就再点一次自己的图标，或点自己标题栏的 ✕。
  webAiMarkOn();
  try {
    if (o.wv && o.wv.focus) setTimeout(function () { try { o.wv.focus(); } catch (e) { wbWarn(e) } }, 0);
  } catch (e) { wbWarn(e) }
}
function webAiHide(key) {
  const o = webAiWins[key];
  if (!o) return;
  o.el.classList.add('warm');
  webAiRecordGeometry(key);
  webAiMarkOn();
}
// 打开 / 收起一个站点的窗口 —— **顶栏图标和画布上的「网页版 AI 节点」共用这一个函数**
// （一个功能只留一处实现：另写一份就会出现两套窗口、两份登录态、两份 guest 内存）。
// forceShow=true 表示"只开不收"：画布上双击节点的语义是**打开**（用户原话"点击选中双击打开"），
//   窗口本来就开着的时候再双击，应该只是把它提到最前面，而不是把它收起来。
// 返回 true = 答应打开了；false = 顶栏站点表里没有这个 key（画布靠它决定要不要提示，不许静默失败）。
function webAiToggle(key, forceShow) {
  if (!WEB_AI.filter(function (s) { return s.key === key; })[0]) return false;
  const o = webAiWins[key];
  if (!forceShow && o && !o.el.classList.contains('warm')) { webAiHide(key); return true; }
  webAiShow(key);
  return true;
}
// ★把浮动窗开关 webAiToggle 挂到全局名 window.__kunWebAiOpen★（供外部窗口 / 备用入口跨窗口调用；
//   本文件顶栏站点图标在内部直调 webAiToggle，不走这个全局名）。
// 为什么多这一行：站点表 / webview 分区 / 登录态 / ⏏ 释放内存全在这一节里管着，外部入口只认这个开关，不碰里面的细节。
// 为什么挂 window 而不是让外部直接引用 webAiToggle：⟳ 会**重新求值整个文件**（页面上下文不变），
//   挂 window 上每次重跑都会被新函数覆盖、不会留旧闭包；调用方取不到时**当场出提示**，不会静默失败。
window.__kunWebAiOpen = webAiToggle;
// ★模型平台控制台入口（2026-12-03）★
// 「工具」弹窗 / 「模型与提供方」弹窗 / 底部余额悬浮卡共用：key 取 WEB_AI 里的 console 站点，
// url 为空 = 站点首页，带 url = 直接落到充值 / 密钥页（窗口已开着就原地导航）。
// 返回 false = 站点表中没有这个 key（调用方退系统浏览器，不静默失败）。
window.__dshOpenModelConsole = function (key, url) {
  var site = WEB_AI.filter(function (s) { return s.key === key; })[0];
  if (!site) return false;
  var o = webAiEnsure(key, 'show');
  if (!o) return false;
  var target = String(url || '');
  if (target && o.wv) {
    try { o.wv.loadURL(target); }
    catch (e) {
      try { o.wv.setAttribute('src', target); } catch (err) { wbWarn(err); }
    }
  }
  return true;
};
// ---- 打开/展开「当前场景里的某个面板」（2026-11-17：SnowLuma 控制台从浮动窗改成面板）----
// 面板元素由 makePanel 打上 data-panel-id；这里只找**当前场景**里的那一个。
// ⚠ 找不到就返回 false，由调用方提示"先切到社交场景"——不偷偷切场景（切场景会重建整个 grid，
//   别的面板状态、展开态都会被收掉，用户会莫名少一块）。
// opts.expand = true 时顺手点 ▲（面板 json 要写 "expand": true 才有这个按钮；
//   只写了 expandX 的面板没有 ▲，就退回点 ◀ 左右展开）。
window.__kunOpenPanel = function (panelId, opts) {
  const id = String(panelId || '').trim();
  if (!id) return false;
  let wrap = null;
  // 2026-11-18 场景暂存后：只认**活动舞台**的网格（#grid 只在活动 stage 上），别把暂存在后台的场景面板当成"当前场景"
  try { wrap = document.querySelector('#grid .panel[data-panel-id="' + id.replace(/"/g, '\\"') + '"]'); } catch (e) { wrap = null; }
  if (!wrap) return false;
  try { wrap.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch (e) { wbWarn(e) }
  if (opts && opts.expand) {
    const btn = wrap.querySelector('.panel-expand:not(.panel-expand-x)') || wrap.querySelector('.panel-expand');
    if (btn && !expandedStateOf(wrap)) { try { btn.click(); } catch (e) { wbWarn(e) } }
  }
  return true;
};
// ★给网页版 AI 桥的"确保挂载"入口（v3.17，2026-09-23）★
// 为什么需要：桥要往某个站的 <webview> 里打脚本，而**没挂到 DOM 上的 webview 拒绝执行**
//   （electron：`The WebView must be attached to the DOM`）⇒ 一问就 0 字失败，报错还看不懂。
//   挂载只有这一节能做（分区/遮罩/状态点都在这儿），所以给桥一个窄入口：只"显示"，不 toggle（绝不把开着的窗口关掉）。
//   桥那边只在检测到 wv.isConnected === false 时才调它。
window.__kunWebAiEnsure = function (key) {
  try {
    var o = webAiEnsure(String(key), '');
    if (!o) return false;
    if (!o.wv || o.wv.isConnected === false) webAiRebuildGuest(o);   // ⏏ 释放过 / 被卸掉 ⇒ 用同一分区重建
    webAiShow(key);
    return true;
  } catch (e) { return false; }
};
// ★2026-09-30★ 静默挂载（`__kunWebAiSilentMount`）：把窗口和 guest **建好但保持收起**（warm = opacity:0，
//   屏幕上不出现、不抢焦点、不 raise）。和上面 `__kunWebAiEnsure` 的唯一区别就是**不调 webAiShow**。
//   为什么需要它：用户当天明确要求「调用免费 AI 时不要打开新窗口」（他正在录屏，窗口自己蹦出来很恼人）；
//   但 `noWarm` 的站（deepseek）压根没建 webview ⇒ 完全不给入口就等于"必须用户手动点开"。
//   桥在"窗口没开 / guest 被释放 / 刚重载还没挂载"三种情形下改走这条 ⇒ 活照跑、屏幕上一个窗口都不多。
window.__kunWebAiSilentMount = function (key) {
  try {
    var o = webAiEnsure(String(key), 'warm');
    if (!o) return false;
    if (!o.wv || o.wv.isConnected === false) webAiRebuildGuest(o);
    return true;
  } catch (e) { return false; }
};
// 说明：没有 webAiHideOthers —— 五个窗口是互相独立的（见 webAiShow 里的注释），
// 唯一"会收起来"的动作是用户自己点：点图标切换、点 ✕、点 ⏏（释放内存）。
function webAiMarkOn() {
  try {
    Object.keys(webAiWins).forEach(function (k) {
      const btn = document.querySelector('.webai-btn[data-key="' + k + '"]');
      if (btn) btn.classList.toggle('on', !webAiWins[k].el.classList.contains('warm'));
    });
  } catch (e) { wbWarn(e) }
}

// 顶栏那五个图标（插在「淋雨家的工作台」字段后面；✕ 幂等：⟳ 重跑不会插第二排）
// 2026-11-14 · 预热闸门：等引擎就绪再预热外站
// 病因（实测）：渲染层 1.1s 就可见，随即预热 4 个外站 <webview>（豆包/通义/智谱/Kimi）；
//   同一时间引擎还在冷启动，4 个 guest 进程一起抢 CPU 与磁盘 ⇒ 壳内 `engine ready in 19.9s`，
//   壳外同条件 `pnpm dsh web` 只要 12.9～14.1s。把预热挪到引擎就绪之后，让引擎先拿到 CPU。
// 机制：订阅 boot:progress（stage=ready 时开跑）+ 进来先查一次 bootState（已经就绪就别等）；
//   引擎报错（stage=error）也开跑 —— 预热不该拖累"引擎挂了但工作台还能用"的场景。
// 关掉：环境变量 TBS_WARM_GATE_OFF=1（preload 暴露 caps.warmGateOff，对照测量用）。
function warmAfterEngineReady(run) {
  var fired = false;
  function fire() {
    if (fired) return;
    fired = true;
    setTimeout(function () { try { run(); } catch (e) { wbWarn(e); } }, 1500);
  }
  try {
    if (window.app && window.app.onBootProgress && window.app.bootState) {
      window.app.onBootProgress(function (v) {
        if (v && (v.stage === 'ready' || v.stage === 'error')) fire();
      });
      window.app.bootState().then(function (v) {
        if (v && (v.stage === 'ready' || v.stage === 'error')) fire();
      }).catch(function (e) { wbWarn(e); fire(); });
      return;
    }
  } catch (e) { wbWarn(e); }
  fire();
}

function decorateWebAi() {
  try {
    const drag = document.querySelector('#titlebar .titlebar-drag');
    const brand = document.querySelector('#titlebar .brand');
    if (!drag || !brand) return;
    webAiAdopt();                                    // ⟳ 之后先把旧窗口认领回来
    let strip = document.getElementById('webai-strip');
    if (!strip) {
      strip = document.createElement('span');
      strip.id = 'webai-strip';
      strip.className = 'webai-strip';
      strip.setAttribute('role', 'group');
      strip.setAttribute('aria-label', '网页版 AI');
      brand.parentNode.insertBefore(strip, brand.nextSibling);   // ★紧跟品牌字段之后
    }
    WEB_AI.forEach(function (site, i) {
      if (site.hidden) return;   // hidden 的站点（如 snowluma 桥接）只走面板按钮，不占顶栏图标位
      let btn = strip.querySelector('.webai-btn[data-key="' + site.key + '"]');
      if (!btn) {
        btn = document.createElement('button');
        btn.className = 'webai-btn';
        btn.dataset.key = site.key;
        btn.dataset.st = 'none';
        btn.dataset.fb = site.fallback;
        btn.title = site.name + '（点一下开一个窗口，再点收起）' + (site.tip ? '　·　' + site.tip : '');
        const img = document.createElement('img');
        img.src = site.icon;
        img.alt = site.name;
        img.draggable = false;
        img.onerror = function () { try { btn.classList.add('noimg'); this.remove(); } catch (e) { wbWarn(e) } };
        btn.appendChild(img);
        btn.addEventListener('click', function () {
          // 已开着 → 再点收起；否则打开。判定/动作都在 webAiToggle 里（顶栏图标与外部入口走同一个函数）
          webAiToggle(site.key);
        });
        strip.appendChild(btn);
      }
    });
    // ★预热★ 只排一轮（按站点表下标错峰 700ms 一个，别在启动瞬间五个站点一起抢网络）。
    // 状态记在 WEB_AI_ST.warmed 上 ⇒ 点「⟳」重跑这个函数也不会再排第二轮、不会再建第二套窗口。
    // ★但必须先确认壳侧放行了这些站点的"自身跳转"（app.caps.webaiGuestFreeNav）：
    //   老壳（main.js 未换）会把站点自己的一次跳转/登录 SSO 丢给系统浏览器并取消导航 ⇒
    //   一开 GUI 就自动弹出豆包/智谱的网页，而且千问/智谱的登录框被掐掉。
    //   老壳下干脆不预热（点开时才加载），重启一次 GUI 后这个能力位出现，预热自动恢复。
    const warmOk = !!(window.app && window.app.caps && window.app.caps.webaiGuestFreeNav);
    const warmGateOff = !!(window.app && window.app.caps && window.app.caps.warmGateOff);
    function runWarm() {
      WEB_AI.forEach(function (s, k) {   // k 只是站点表下标、用来错峰（跳过 noWarm 的站会留个空档，无害）
        if (s.noWarm) return;             // 不预热的站：点开时才建 webview（省一份常驻 guest 内存）
        setTimeout(function () { try { webAiEnsure(s.key, 'warm'); } catch (e) { wbWarn(e) } }, k * 700);
      });
    }
    if (!WEB_AI_ST.warmed && warmOk) {
      WEB_AI_ST.warmed = true;
      // 默认等引擎就绪再预热（见 warmAfterEngineReady 的注释）；TBS_WARM_GATE_OFF=1 时维持旧行为
      if (warmGateOff) runWarm(); else warmAfterEngineReady(runWarm);
    } else if (!WEB_AI_ST.warmed && !WEB_AI_ST.warmOff) {
      WEB_AI_ST.warmOff = true;
      if (window.console && console.info) {
        console.info('[webai] 壳还是旧策略（main.js/preload.js 需重启 GUI）→ 暂不预热，避免自动弹出系统浏览器');
      }
      const tip = '　·　重启一次 GUI 后自动开启"秒开预热"';
      WEB_AI.forEach(function (site) {
        const b = strip.querySelector('.webai-btn[data-key="' + site.key + '"]');
        if (b && b.title.indexOf('重启一次 GUI') < 0) b.title += tip;
      });
    }
    webAiMarkOn();
  } catch (e) { wbWarn(e) }
}
