// 工作台 — 渲染层主逻辑（多场景版）
// 场景 0：DSH 引擎（默认初始界面，webview 内嵌，带 token）
// 场景 1..N：本地场景（scenarios/*.json 配置 + renderers 分发）
// 顶层声明一律用 var：刷新按钮会带时间戳重复加载本文件，const/let 重复声明会直接报错导致热更新失效
'use strict';

// 静默 catch 的统一出口（2026-11-13）：被吞掉的错误至少留一条痕。
//   为什么：全仓 300+ 处 `catch (e) { /* 忽略 */ }`，故障表现只剩"点一下没反应"，排障只能猜。
//   落地：写进 外壳\server.log（走 preload 的 diagLog 通道），同一条（位置+消息）只记一次，避免轮询刷屏。
var wbWarn = function (e, tag) {
  try {
    var seen = window.__WB_WARN_SEEN || (window.__WB_WARN_SEEN = {});
    var msg = (e && (e.message || String(e))) || "unknown";
    var at = "";
    try {
      var st = String(new Error().stack || "").split("\n");
      at = (st[2] || st[1] || "").trim().replace(/^at\s+/, "");
    } catch (x) { at = ""; }
    var key = String(tag || "") + "|" + msg.slice(0, 120) + "|" + at;
    if (seen[key]) return;
    seen[key] = 1;
    var line = "[renderer-warn] " + (tag ? "(" + tag + ") " : "") + msg + " @ " + at;
    if (window.app && window.app.diagLog) window.app.diagLog(line);
    else if (window.console) window.console.warn(line);
  } catch (x) { wbWarn(x) }
};
window.__wbWarn = wbWarn;

var el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

// ---------- 主题感知：画布本身透明（clearRect），底色来自 CSS ----------
// 浅色主题下"白色前景"（十字线等）必须反转成深色，否则在浅底上看不见
function isLightTheme() {
  try { return document.documentElement.dataset.theme === 'light'; } catch (e) { return false; }
}
// 画布前景色：深色主题 → 白系；浅色主题 → 深灰蓝系
// 读主题令牌的真实色（canvas 的 fillStyle/strokeStyle 不吃 var(--x)，必须给具体色）
function cssVar(name, fallback) {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback || '';
  } catch (e) { return fallback || ''; }
}
function canvasFg(alpha) {
  return isLightTheme() ? 'rgba(15, 23, 42, ' + alpha + ')' : 'rgba(255, 255, 255, ' + alpha + ')';
}

// ---------- 多公司模板：把"当前场景 id"告知主进程（幂等，仅在变化时发 IPC）----------
// 场景 json 的 meta 可覆盖：ssh / svc / paths / mappings / logs / urls / pinTarget
// meta 缺省时主进程全部回落 oa.db 全局配置 → 原有场景行为不变
var oaScenarioSynced = null;
var oaSyncScenario = (meta) => {
  const sid = (meta && meta.scenario) || 'oa-ops';
  if (sid === oaScenarioSynced) return sid;
  oaScenarioSynced = sid;
  try {
    const K = window.app && window.app.oa;
    if (K && K.setScenario) K.setScenario(sid);
  } catch (e) { wbWarn(e) }
  return sid;
};

// ---------- 面板轮询助手（省流量：不可见即暂停，恢复可见立刻刷新一次）----------
// 背景：每个面板的采集都要新起 Python + SSH 连接（约 0.3s CPU + 一次握手）。
// 原间隔（dash 15s / logs 6s / files 20s / web 15s）合计约 1200 次 SSH/小时，属明显浪费。
// 现规则：间隔放大到 30~60s + 主进程 TTL 缓存 + 窗口不可见（最小化/切走）时完全停轮询。
var oaPoll = (intervalMs, fn) => {
  let timer = null, stopped = false;
  const start = () => { if (timer === null && !stopped) timer = setInterval(fn, intervalMs); };
  const stop = () => { if (timer !== null) { clearInterval(timer); timer = null; } };
  const onVis = () => {
    if (document.hidden) { stop(); return; }
    try { fn(); } catch (e) { wbWarn(e) }   // 回到可见 → 立即补一次
    start();
  };
  document.addEventListener('visibilitychange', onVis);
  if (!document.hidden) start();
  return () => { stopped = true; stop(); document.removeEventListener('visibilitychange', onVis); };
};

// ---------- 面板是否"醒着"（2026-11-20）----------
// 场景暂存会把切走的场景留在 DOM 里（opacity:0），旧面板的定时器却没停 ⇒ 后台仍在轮询。
// 高频轮询（≤1s 级）先过这一道：窗口隐藏或所在 stage 不是活动场景就跳过这一轮。
var panelAwake = (el) => {
  try {
    if (document.hidden) return false;
    const host = el && el.closest ? el.closest('#scenario-view') : null;
    if (host && !host.classList.contains('active')) return false;   // 切到引擎视图时整个场景视图被盖住
    const st = el && el.closest ? el.closest('.scene-stage') : null;
    return !st || st.classList.contains('active');
  } catch (e) { return true; }
};

// ---------- 工具 ----------
function mktColor(v) {
  if (v == null) return '';
  // 兼容 "+0.52%" / "-0.30%" / "-4.23" / 数值等格式
  const n = Number(String(v).replace(/[+%]/g, ''));
  if (n > 0) return 'var(--up)';   // A股红涨（走令牌，浅色主题自动换深红）
  if (n < 0) return 'var(--down)'; // A股绿跌
  return '';
}

// ---------- 面板渲染器（本地场景用） ----------
var renderers = {};

// 内嵌页面的 UA：Electron 默认 UA 尾巴上挂着 "Electron/43.4.0"，有的站点一看就把页面盖成
// 「使用环境异常 / 建议使用我们的官方产品」弹窗（DeepSeek 网页版 2026-09-20 实测如此）。
// meta.userAgent 写 "chrome" ⇒ 换成一条**纯 Chrome UA**，Chrome 版本取当前 Electron 真实内核版本
// （process.versions.chrome，不写死、不撒谎）；也可以直接写完整 UA 字符串；不写 = 不动（用默认）。
// 为什么用函数声明而不是顶层 const/let：renderers.js 会被反复 ⟳ 重新求值，顶层 const 会重复声明报错。
// 2026-11-27：从 links 块挪到共享区 —— social（链接/内嵌）与程序开发（网页预览）两边都用。
function resolveEmbedUA(v) {
  if (!v) return '';
  if (v !== 'chrome' && v !== true) return String(v);
  var ver = '';
  try { ver = (typeof process !== 'undefined' && process.versions && process.versions.chrome) || ''; } catch (e) { ver = ''; }
  return 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/'
    + (ver || '<IP>') + ' Safari/537.36';
}

// ---------- 跨分区共用的两个小工具（2026-11-27 从 flow 块挪上来）----------
// 为什么在共享区：flowPathParts 被 flow 画布与程序开发查文件共用；VIEW_LANG 被预览面板
//（view）与 flow 的「看文件」共用。它们原来写在 flow 块里，别组一引用，拆 flow 就整块带走。
// 文件名 / 目录 拆开（节点第三行只显示文件名，完整路径进 tooltip）
function flowPathParts(p) {
  var s = String(p || '').trim();
  var i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
  return { file: i >= 0 ? s.slice(i + 1) : s, dir: i >= 0 ? s.slice(0, i) : '' };
}

// ---------- VIEW_LANG：文件名 → CodeMirror 语言/模式（2026-11-25）----------
// 只做「文件叫什么 → 用哪种 CM 模式」这一件事，不碰词法。CM 模式名 = 已 vendored 的
// mode/*.js 注册的名字；认不出返回 ''（langOf）与 null（modeOf），调用方退纯文本。
var VIEW_LANG = (function () {
  var EXT = {
    js: 'js', mjs: 'js', cjs: 'js', jsx: 'js', ts: 'js', tsx: 'js',
    json: 'json', jsonc: 'json',
    css: 'css', scss: 'css', less: 'css',
    html: 'html', htm: 'html', xml: 'html', svg: 'html', vue: 'html', svelte: 'html',
    py: 'py', pyw: 'py',
    java: 'java', kt: 'java', kts: 'java', scala: 'java', cs: 'java', swift: 'java', dart: 'java', gradle: 'java', groovy: 'java',
    c: 'c', h: 'c', cpp: 'c', cc: 'c', cxx: 'c', hpp: 'c', hh: 'c',
    go: 'go',
    rs: 'rs',
    php: 'php',
    rb: 'rb',
    sql: 'sql',
    sh: 'sh', bash: 'sh', zsh: 'sh',
    ps1: 'ps1', psm1: 'ps1',
    yaml: 'yaml', yml: 'yaml',
    toml: 'toml', ini: 'ini', cfg: 'ini', conf: 'ini', env: 'ini', properties: 'ini',
    lua: 'lua',
    r: 'r',
    md: 'md', markdown: 'md'
  };
  var BASENAME = {
    '.gitignore': 'ini',
    '.editorconfig': 'ini'
  };
  var MODE = {
    js: 'javascript',
    json: { name: 'javascript', json: true },
    css: 'css',
    html: 'htmlmixed',
    py: 'python',
    java: 'text/x-java',
    c: 'text/x-csrc',
    go: 'go',
    rs: 'rust',
    php: 'php',
    rb: 'ruby',
    sql: 'text/x-sql',
    sh: 'shell',
    ps1: 'powershell',
    yaml: 'yaml',
    toml: 'toml',
    ini: 'properties',
    lua: 'lua',
    r: 'r',
    md: 'markdown',
    docker: 'dockerfile'
  };
  function base(p) {
    var s = String(p == null ? '' : p).replace(/\\/g, '/');
    var i = s.lastIndexOf('/');
    return i >= 0 ? s.slice(i + 1) : s;
  }
  function langOf(p) {
    var b = base(p).toLowerCase();
    var bare = b.replace(/\.(bak|orig|sample|example|dist)$/, '');
    if (BASENAME[bare]) return BASENAME[bare];
    if (/^dockerfile(\b|[-_.])/.test(bare)) return 'docker';
    if (/^\.env(\.|$)/.test(b)) return 'ini';   // .env / .env.local / .env.production
    var m = /\.([A-Za-z0-9]+)$/.exec(b);
    return m ? (EXT[m[1]] || '') : '';
  }
  function modeOf(lang) {
    return MODE[lang] || null;
  }
  return { langOf: langOf, modeOf: modeOf };
})();

// 面板之间互相喊话：预览面板（renderers.view）把自己的小 API 注册到 window.__kunViews[面板id]，
// 别的面板（流程画布双击节点 / 程序开发查文件）靠它把"要看的文件"递过去。所有面板在**同一个文档**里，
// 所以同文档直接调函数就够了 —— 这一层不需要任何新 IPC（跨进程的 AI 面板才需要走文件）。
// 2026-11-27：从 flow 块挪到共享区 —— 它是跨分区的共用入口（flow 与 dev 两组都用），
//   留在任何一组里，另一组切走就调不到。
function flowFindView(preferId) {
  var m = (typeof window !== 'undefined' && window.__kunViews) || {};
  if (preferId && m[preferId]) return m[preferId];
  var ks = Object.keys(m);
  return ks.length ? m[ks[0]] : null;
}

// ---------- 面板「展开到最高 / 左右展开 / 收起」（AI 助手面板用）----------
// 需求：标题栏两组箭头 —— ▲▼ 上下撑满整个场景的**高度**，◀▶ 左右撑满整个场景的**宽度**；
//       展开时其它面板位置**完全不动**；箭头翻转，再点收回原状；两轴都展开 = 铺满整格。
// 关键点：面板本来是 grid item，直接改成 absolute 会让其余面板**回流跑位**，
//        所以展开前先在原位置插一个「占位格」（同 grid-column/grid-row），把版面钉住。
// 动效：以「原格子几何 → 目标几何」在 top/left/width/height 上做 CSS 过渡（320ms），配青色描边高亮、
//        扫描光带、以及压暗其它面板的聚焦层。
//        ⚠ 刻意不用 transform 缩放：面板里是 <webview>，guest view 对祖先 transform 跟随不稳。
// 展开中的面板（**可以同时展开多个**：2026-09-20 用户要求"两个 AI 窗口能同时展开"）。
// 顺序 = 展开先后，用来定 z-index（后展开的压住先展开的）和 ESC 的退栈顺序。
// 元素形如 { wrap, slot, btn, btnX, axes:{v,h}, seq, onResize, onKey, backdrop }
var panelExpandStates = [];
var panelExpandZ = 60;         // 展开面板的 z-index 基数，每展开一个 +1
var PANEL_ANIM_MS = 320;

function panelMotionOff() {
  try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; }
}

// 把面板从「当前几何」过渡到 toRect（fixed 定位下改 top/left/width/height），结束后回调 done
function animatePanelBox(wrap, toRect, done) {
  // 同一面板连续换目标（先上下再左右 / 展开途中又点收起）时，只有最新这次动画能收尾，
  // 旧动画残留的 transitionend / 兜底 setTimeout 不许把新动画的过渡类摘掉
  wrap.__panelAnimToken = (wrap.__panelAnimToken || 0) + 1;
  const myToken = wrap.__panelAnimToken;
  wrap.classList.add('panel-anim');
  void wrap.offsetWidth;   // 强制回流：保证起始帧先落地，过渡才会跑
  setPanelRect(wrap, toRect);
  var finished = false;
  var finish = function () {
    if (finished || myToken !== wrap.__panelAnimToken) return;
    finished = true;
    try { wrap.classList.remove('panel-anim'); } catch (e) { wbWarn(e) }
    wrap.removeEventListener('transitionend', onEnd);
    if (done) done();
  };
  // 上下展开看 height、左右展开看 width —— 两个都算，哪条先跑完就先收尾
  var onEnd = function (e) { if (e.target === wrap && (e.propertyName === 'height' || e.propertyName === 'width')) finish(); };
  wrap.addEventListener('transitionend', onEnd);
  setTimeout(finish, PANEL_ANIM_MS + 140);   // 兜底：transitionend 偶发不触发
}

function setPanelRect(wrap, rect) {
  wrap.style.left = Math.round(rect.left) + 'px';
  wrap.style.top = Math.round(rect.top) + 'px';
  wrap.style.width = Math.round(rect.width) + 'px';
  wrap.style.height = Math.round(rect.height) + 'px';
}

// 目标几何：axes.v = 上下撑满（top/height 取网格）；axes.h = 左右撑满（left/width 取网格）；
// 没展开的那一轴保持原格子（以占位格为准）的位置与尺寸。
function panelExpandRect(gridEl, slot, axes) {
  const g = gridEl.getBoundingClientRect();
  const s = slot.getBoundingClientRect();
  return {
    left: axes.h ? g.left : s.left,
    top: axes.v ? g.top : s.top,
    width: axes.h ? g.width : s.width,
    height: axes.v ? g.height : s.height,
  };
}

// 箭头 / 提示随展开轴翻转（上下、左右各自独立）
function syncExpandButtons(st) {
  const v = !!(st.axes && st.axes.v);
  const h = !!(st.axes && st.axes.h);
  if (st.btn) {
    st.btn.textContent = v ? '▼' : '▲';
    st.btn.title = v ? '收起（恢复原来的高度）' : '展开到最高（再点一次收起）';
  }
  if (st.btnX) {
    st.btnX.textContent = h ? '▶' : '◀';
    st.btnX.title = h ? '收起（恢复原来的宽度）' : '左右展开到满宽（再点一次收起）';
  }
}

// 找到某个面板的展开状态（没展开 = null）
function expandedStateOf(wrap) {
  for (var i = 0; i < panelExpandStates.length; i++) {
    if (panelExpandStates[i].wrap === wrap) return panelExpandStates[i];
  }
  return null;
}

// 收起：`collapsePanel(wrap)` 只收这一个；`collapsePanel()` 不带参数 = 全收（切场景时 renderer.js 用的就是这种）。
function collapsePanel(wrap) {
  if (!panelExpandStates.length) return;
  var targets = wrap ? panelExpandStates.filter(function (s) { return s.wrap === wrap; })
                     : panelExpandStates.slice();
  if (!targets.length) return;
  // 逆序收（后展开的先收），动画重叠时视觉更像"退栈"
  for (var i = targets.length - 1; i >= 0; i--) collapseOne(targets[i]);
}

function collapseOne(st) {
  if (!st) return;
  var at = panelExpandStates.indexOf(st);
  if (at >= 0) panelExpandStates.splice(at, 1);
  try {
    const wrap = st.wrap;
    st.seq = (st.seq || 0) + 1;   // 让进行中的展开动画回调失效（别再解冻/干扰收起）
    st.axes = { v: false, h: false };
    syncExpandButtons(st);
    // 目标几何 = 占位格（原格子）；占位格在展开期间一直钉着，所以这里能直接量到
    let toRect = null;
    try { if (st.slot && st.slot.parentNode) toRect = st.slot.getBoundingClientRect(); } catch (e) { toRect = null; }
    window.removeEventListener('resize', st.onResize);
    document.removeEventListener('keydown', st.onKey, true);
    if (st.backdrop) {
      const b = st.backdrop;
      try { b.classList.remove('on'); } catch (e) { wbWarn(e) }
      setTimeout(function () { try { if (b.parentNode) b.parentNode.removeChild(b); } catch (e) { wbWarn(e) } }, PANEL_ANIM_MS + 60);
    }
    const reset = function () {
      try {
        clearPanelFreeze(wrap);
        wrap.classList.remove('panel-expanded');
        wrap.classList.remove('panel-anim');
        wrap.style.position = '';
        wrap.style.zIndex = '';
        wrap.style.left = '';
        wrap.style.top = '';
        wrap.style.width = '';
        wrap.style.height = '';
        if (st.slot && st.slot.parentNode) st.slot.parentNode.removeChild(st.slot);
      } catch (e) { wbWarn(e) }
    };
    // 收起同理：贴住不动的边冻结 → 缩回动画 → 解冻（内容不会来回跳）
    if (toRect && wrap.isConnected && !panelMotionOff()) {
      const from = wrap.getBoundingClientRect();
      clearPanelFreeze(wrap);   // 展开动画若还冻着，先解掉，再按反方向重新冻结
      const unfreeze = freezePanelWebviews(wrap, panelFreezeOpts(from, toRect));
      wrap.__panelUnfreeze = unfreeze;
      animatePanelBox(wrap, toRect, function () { try { unfreeze(); } catch (e) { wbWarn(e) } reset(); });
    } else {
      reset();
    }
  } catch (e) { wbWarn(e) }
}

// 展开/收起时把面板里的 <webview> **冻结住变化的那一轴**（尺寸不变 + 钉住不动的边）。
//
// 为什么这么做：面板展开是「一条边不动、另一条边往外长」。若让 webview 跟着逐帧变尺寸，
// guest（DSH 对话页，独立进程）会每帧重排 → 内容抖。冻结后 guest 全程只重排 1 次。
//
// ⚠⚠ 必须用 absolute + 钉住不动的边，**不能**用 flex 的 margin-top:auto：
//    收起时容器会变得比冻结尺寸更小，flex 在「负剩余空间」下会把 auto 边距当 0，
//    元素被顶到上方、底部被裁 → 贴底的输入框整块消失，解冻后才跳回来（踩过的坑）。
//    绝对定位 + bottom:0 / left:0 则始终以那条边对齐容器，超出部分从另一边被裁 →
//    输入框全程可见，展开/收起都不跳。
//
// opts：{ freezeWidth, freezeHeight, pinBottom, pinLeft, pinRight }
//   上下展开：freezeHeight + pinBottom
//   左右展开：freezeWidth + 钉住不动的那条竖边（pinLeft / pinRight）
//   两轴同时展开：两个都冻，钉底部 + 一条竖边
function freezePanelWebviews(wrap, opts) {
  opts = opts || { freezeHeight: true, pinBottom: true };
  const freezeW = !!opts.freezeWidth;
  const freezeH = !!opts.freezeHeight;
  if (!freezeW && !freezeH) return function () { };
  const list = [];
  try {
    wrap.querySelectorAll('webview').forEach(function (wv) {
      const r = wv.getBoundingClientRect();
      const w = Math.round(r.width), h = Math.round(r.height);
      if (freezeW && !w) return;
      if (freezeH && !h) return;
      const body = wv.parentElement;
      let changedBodyPos = false;
      if (body) {
        try {
          if (getComputedStyle(body).position === 'static') { body.style.position = 'relative'; changedBodyPos = true; }
        } catch (e) { wbWarn(e) }
      }
      list.push({ wv: wv, body: body, changedBodyPos: changedBodyPos });
      wv.style.position = 'absolute';
      wv.style.flex = 'none';
      if (freezeW) {
        wv.style.width = w + 'px';
        if (opts.pinRight) { wv.style.right = '0'; wv.style.left = ''; }
        else { wv.style.left = '0'; wv.style.right = ''; }
      } else {
        wv.style.left = '0';
        wv.style.right = '0';
      }
      if (freezeH) {
        wv.style.height = h + 'px';
        if (opts.pinBottom) wv.style.bottom = '0';
      } else {
        wv.style.top = '0';
        wv.style.bottom = '0';
      }
    });
  } catch (e) { wbWarn(e) }
  if (!list.length) return function () { };
  return function unfreeze() {
    list.forEach(function (it) {
      try {
        const wv = it.wv;
        wv.style.position = '';
        wv.style.left = '';
        wv.style.right = '';
        wv.style.top = '';
        wv.style.bottom = '';
        wv.style.width = '';
        wv.style.height = '';
        wv.style.flex = '';
        if (it.changedBodyPos && it.body) it.body.style.position = '';
      } catch (e) { wbWarn(e) }
    });
  };
}

// 冻结策略：哪一轴的尺寸真的在变就冻哪一轴；左右变宽时钉住**位移更小的那条竖边**
// （按起止几何算，不只看当前展开轴 —— 从「上下+左右」收回左右时，宽度也在变）
function panelFreezeOpts(from, to) {
  const widthDelta = Math.abs(to.width - from.width) > 1;
  const heightDelta = Math.abs(to.height - from.height) > 1;
  const opts = {
    freezeWidth: widthDelta,
    freezeHeight: heightDelta,
    pinBottom: heightDelta,
    pinLeft: false,
    pinRight: false,
  };
  if (widthDelta) {
    const dLeft = Math.abs(Math.round(to.left) - Math.round(from.left));
    const dRight = Math.abs(Math.round(to.left + to.width) - Math.round(from.left + from.width));
    if (dLeft > 1 && dRight < dLeft) opts.pinRight = true;
    else opts.pinLeft = true;
  }
  return opts;
}

// 当前面板上还挂着的冻结句柄：收尾 / 收起时统一清掉，避免"动画被打断后 webview 卡在冻结尺寸"
function clearPanelFreeze(wrap) {
  try {
    if (wrap && wrap.__panelUnfreeze) { wrap.__panelUnfreeze(); wrap.__panelUnfreeze = null; }
  } catch (e) { wbWarn(e) }
}

// 从当前几何动画到 toRect；同一面板的新动画会顶掉旧动画的回调（seq 对不上就不解冻）
function startPanelAnim(wrap, st, toRect) {
  const from = wrap.getBoundingClientRect();
  if (panelMotionOff()) { clearPanelFreeze(wrap); setPanelRect(wrap, toRect); return; }
  st.seq = (st.seq || 0) + 1;
  const mySeq = st.seq;
  clearPanelFreeze(wrap);   // 上一轮冻结先解掉，再按新轴冻结（中途换目标 / 连续点击）
  const unfreeze = freezePanelWebviews(wrap, panelFreezeOpts(from, toRect));
  wrap.__panelUnfreeze = unfreeze;
  animatePanelBox(wrap, toRect, function () {
    if (mySeq !== st.seq) return;   // 已被更新的动画接管：由新的冻结 / 解冻负责收尾
    try { unfreeze(); } catch (e) { wbWarn(e) }
    if (wrap.__panelUnfreeze === unfreeze) wrap.__panelUnfreeze = null;
  });
}

// 设置一个面板要展开的轴（{v,h}）；两轴都 false = 收起。
// 已在展开态时只换目标几何 —— 先上下、再左右 ⇒ 两轴都展开，铺满整格。
function setPanelExpand(wrap, axes, btn, btnX) {
  const gridEl = wrap.parentElement;
  if (!gridEl) return;
  const want = { v: !!(axes && axes.v), h: !!(axes && axes.h) };
  if (!want.v && !want.h) { collapsePanel(wrap); return; }
  const st0 = expandedStateOf(wrap);
  try {
    if (st0) {
      st0.axes = want;
      if (btn) st0.btn = btn;
      if (btnX) st0.btnX = btnX;
      syncExpandButtons(st0);
      startPanelAnim(wrap, st0, panelExpandRect(gridEl, st0.slot, want));
      return;
    }
    const from = wrap.getBoundingClientRect();   // ① 原格子几何
    // ② 占位：同坐标同跨度的空格子，保证其它面板不动
    const slot = el('div', 'panel-slot');
    slot.style.gridColumn = wrap.style.gridColumn;
    slot.style.gridRow = wrap.style.gridRow;
    gridEl.insertBefore(slot, wrap);
    // ③ 目标几何：展开的那一轴取整个网格，另一轴保持原格子（以占位格为准）。
    //    ⚠ 必须用 position:fixed + 视口坐标：
    //    带 grid-column/grid-row 的网格项改成 absolute 后，**包含块是它自己那一格网格区**
    //    而不是整个网格 —— 用"相对网格的偏移"会再叠加一次格子起点，导致面板右移/下移一格
    //    （现象：面板"脱离场景"、跑到别的列还超出底边）。
    const to = panelExpandRect(gridEl, slot, want);
    // ④ 先落到「起点」：fixed + 原格子几何（此刻不动画）
    wrap.style.position = 'fixed';
    wrap.style.zIndex = String(++panelExpandZ);   // 后展开的压住先展开的
    setPanelRect(wrap, from);
    wrap.classList.add('panel-expanded');
    // ⑤ 聚焦层（全屏压暗 + 青色渐变）**已按用户要求关闭**：
    //    "光效要围绕着窗口，不是全屏都有" → 现在只保留环绕面板的常驻光环（见 styles.css 的 .panel-expanded）。
    //    想恢复全屏压暗：把下面三行取消注释即可（.grid-backdrop 的 CSS 仍在）。
    // const backdrop = el('div', 'grid-backdrop');
    // gridEl.appendChild(backdrop);
    // requestAnimationFrame(function () { try { backdrop.classList.add('on'); } catch (e) { /* ignore */ } });
    const backdrop = null;
    const st = { wrap, slot, btn: btn || null, btnX: btnX || null, axes: want, seq: 0,
                 onResize: null, onKey: null, backdrop };
    syncExpandButtons(st);
    // ⑥ 窗口尺寸变化时按当前轴重新贴合（不带动画）；ESC 收起**最上层那个**（连按 = 逐个退栈）；
    //    面板若已被移出文档则自动清理（只清自己，别把别的面板一起收了）
    st.onResize = () => {
      if (!wrap.isConnected) { collapsePanel(wrap); return; }
      try {
        wrap.classList.remove('panel-anim');
        setPanelRect(wrap, panelExpandRect(gridEl, slot, st.axes));
      } catch (e) { wbWarn(e) }
    };
    st.onKey = (e) => {
      if (!wrap.isConnected) { collapsePanel(wrap); return; }
      // 多个面板同时展开时，ESC 只收最上层那个（= 最后展开的），再按一次收下一个
      if (e.key === 'Escape' && panelExpandStates[panelExpandStates.length - 1] === st) collapsePanel(wrap);
    };
    window.addEventListener('resize', st.onResize);
    document.addEventListener('keydown', st.onKey, true);
    panelExpandStates.push(st);
    // ⑦ 过渡到目标几何：动画期间冻结 webview（内容只重排 1 次），结束后解冻。
    startPanelAnim(wrap, st, to);
  } catch (e) { wbWarn(e) }
}

// 老入口保留：只要求"上下展开"（若面板已经左右展开，保留那一轴，不把宽度收回去）
function expandPanel(wrap, btn) {
  const st = expandedStateOf(wrap);
  setPanelExpand(wrap, { v: true, h: !!(st && st.axes && st.axes.h) }, btn, st ? st.btnX : null);
}

function panelHead(title, sub) {
  const head = el('div', 'panel-head');
  head.appendChild(el('span', 'panel-title', title));
  if (sub) head.appendChild(el('span', 'panel-sub', sub));
  return head;
}

function makePanel(meta, idx) {
  const wrap = el('section', 'panel');
  if (meta && meta.type === 'rail') wrap.classList.add('panel-rail');
  // 面板元素上挂一份 meta：拖拽结束后的「排格 + 补洞」（packAutoGrid）要按它算坐标与跨度
  wrap.__meta = meta;
  // 显式坐标（meta.col/meta.row）+ 尺寸：合并成完整简写（如 "2 / span 3"）。
  // 注意：不能先设 gridRow="span N" 再覆盖 gridRowStart —— start 覆盖后 end 变 auto，高度会塌成 1 行。
  wrap.style.gridColumn = (meta.col ? meta.col + ' / span ' : 'span ') + (meta.w || 2);
  wrap.style.gridRow = (meta.row ? meta.row + ' / span ' : 'span ') + (meta.h || 2);
  wrap.dataset.panelId = meta.id;
  const head = panelHead(meta.title, meta.sub || '');
  // 面板序号徽标（方便用户指定要修改哪个窗口）——两位补零，配合 .panel-badge 科技感样式
  //   窄功能条（meta.noBadge）不显示序号，避免 1 列宽时把标题挤换行。
  if (meta.noBadge !== true) {
    const badge = el('span', 'panel-badge', String(idx + 1).padStart(2, '0'));
    badge.title = '面板序号';
    head.insertBefore(badge, head.firstChild);
  }
  // 展开按钮：AI 面板（harness）默认同时有「上下 ▲」与「左右 ◀」；别的类型想有就在场景 json 里
  // 写 "expand": true（两轴都有）或 "expandX": true（只加左右）。放标题**右边**、不居中——居中会撞上
  // 右侧的重新加载按钮 / 引擎状态字，窄面板尤其明显。
  // 展开逻辑与本按钮无关（setPanelExpand 是通用的：占位格 + position:fixed 撑满网格的某一轴），
  // 所以 embed 这类面板一样能"向上 / 向左右展开"：动画期间 webview 冻结，新增区域出现在内容上方 / 侧边。
  if (meta.type === 'harness' || meta.expand || meta.expandX) {
    const canV = (meta.type === 'harness' || meta.expand);
    const canH = (meta.type === 'harness' || meta.expand || meta.expandX);
    const exp = canV ? el('button', 'panel-expand', '▲') : null;
    const expX = canH ? el('button', 'panel-expand panel-expand-x', '◀') : null;
    // 两个按钮共用一套状态：点哪个就翻哪个轴，两轴都翻回来 = 收起
    const toggleAxis = function (axis) {
      const st = expandedStateOf(wrap);
      const cur = st ? st.axes : { v: false, h: false };
      const next = { v: !!cur.v, h: !!cur.h };
      next[axis] = !next[axis];
      if (!next.v && !next.h) { collapsePanel(wrap); return; }
      setPanelExpand(wrap, next, exp, expX);
    };
    if (exp) {
      exp.type = 'button';
      exp.title = '展开到最高（再点一次收起）';
      exp.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        toggleAxis('v');
      });
    }
    if (expX) {
      expX.type = 'button';
      expX.title = '左右展开到满宽（再点一次收起）';
      expX.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        toggleAxis('h');
      });
    }
    // 插在标题之后（▲ 在前、◀ 随后），保持「标题 → 展开按钮 → 右侧工具」的阅读顺序
    const titleEl = head.querySelector('.panel-title');
    const anchor = (titleEl && titleEl.nextSibling) ? titleEl.nextSibling : null;
    [exp, expX].forEach(function (b) {
      if (!b) return;
      if (anchor) head.insertBefore(b, anchor);
      else head.appendChild(b);
    });
  }
  wrap.appendChild(head);
  const body = el('div', 'panel-body');
  body.dataset.kind = meta.type;
  wrap.appendChild(body);
  // 自由拖拽缩放已取消（用户要求固定布局）；attachResize 定义保留备用
  // if (!meta.fixed) attachResize(wrap, meta);
  return { wrap, body, head };
}

// ---------- 面板自由拖拽调大小（四边/四角，相邻上下左右可调） ----------
// 调节上限 = 整个工作区（#grid）大小：宽不超过总列数，高不超过网格总行数
var GRID_COLS = 4;   // 与 #grid 的 grid-template-columns 一致（总窗口列数；场景 json 可用 cols 覆写）

// 当前场景实际的网格列数：renderer.js 会按场景 json 的 cols 覆写 #grid 的内联 grid-template-columns。
function gridColsOf(gridEl) {
  try {
    const t = ((gridEl || document.getElementById('grid')).style.gridTemplateColumns || '');
    const m = /repeat\(\s*(\d+)/.exec(t);
    if (m) return Math.max(1, parseInt(m[1], 10));
  } catch (e) { wbWarn(e) }
  return GRID_COLS;
}

// 网格总行数（所有面板 meta.row + meta.h 的最大值）。
function gridRowCount(gridEl) {
  const grid = gridEl || document.getElementById('grid');
  if (!grid) return 1;
  let rows = 1;
  Array.prototype.forEach.call(grid.children, function (p) {
    const m = p && p.__meta;
    if (!m || !m.row) return;
    rows = Math.max(rows, (Number(m.row) || 1) + (Number(m.h) || 2) - 1);
  });
  return Math.max(1, rows);
}

// 一格的实际像素宽度 / 高度：把鼠标位移换算成"格"。
// 优先按面板自身尺寸推算（最准）；面板还没排好时（clientWidth/Height 为 0）退回按网格实测算 ——
// 分母是 0 会让一次轻拖直接跨好几格（2026-09-26：独立窗口里 AI 面板被拖成整行宽就是这个坑）。
function gridCellW(panel) {
  try {
    const m = panel && panel.__meta;
    if (m && m.w && panel.clientWidth > 24) return panel.clientWidth / m.w;
  } catch (e) { wbWarn(e) }
  const grid = document.getElementById('grid');
  if (!grid) return 200;
  const gap = parseFloat(getComputedStyle(grid).columnGap);
  const gapPx = Number.isFinite(gap) ? gap : 10;   // 2026-11-24 面板阵列 gap 归零：0 是合法值，不能 `|| 10` 兜成 10
  const cols = gridColsOf(grid);
  return Math.max(30, (grid.getBoundingClientRect().width - gapPx * (cols - 1)) / cols);
}

function gridCellH(panel) {
  try {
    const m = panel && panel.__meta;
    if (m && m.h && panel.clientHeight > 24) return panel.clientHeight / m.h;
  } catch (e) { wbWarn(e) }
  const grid = document.getElementById('grid');
  if (!grid) return 100;
  const gap = parseFloat(getComputedStyle(grid).rowGap);
  const gapPx = Number.isFinite(gap) ? gap : 10;   // 同上：gap:0 不能被兜成 10
  const rows = gridRowCount(grid);
  return Math.max(24, (grid.getBoundingClientRect().height - gapPx * (rows - 1)) / rows);
}

// ---------- 纯自动流场景的排格器：紧凑首适配 + 拉伸补洞 ----------
// 背景（2026-09-26 用户截图）：json 里一个 col/row 都没写的场景（当前只有 oa-ops）原本交给 CSS 自动流排，
//   而 CSS 的规则是"这一排放不下就往下挪" —— 把 AI 面板拖成整行宽（4 列）后，第 3-4 行（列 1 被
//   「网址」这个 1 列 2 行的面板占着）放不下它 ⇒ AI 面板被挪到第 5-6 行，第 3-4 行列 2-4 空成一个大洞，
//   网格也从 4 行变 6 行 ⇒ 每行只剩 1/6 高，**所有面板一起被压扁、内容被裁**（服务器状态/操作日志/本地文件全截断）。
// 做法：自己按 DOM 顺序做紧凑首适配（等价 CSS 稀疏自动流），排完再把"每条行带右侧空出来的格子"
//   拉伸给该带上的面板 ⇒ 拖大拖小都不留空洞；拖拽期间面板按 meta.col 原地改大小，不再整场洗牌。
// 幂等：只处理"没有 col/row，或由本函数排过（__autoPacked）"的面板，每次从 meta.w/meta.h 重算；
//   拉伸出来的宽度**不写回 meta.w**（只影响本次显示），所以把面板拖回原样时布局能自己复原。
function packAutoGrid(grid) {
  grid = grid || document.getElementById('grid');
  if (!grid) return;
  // 顺手清掉残留的"展开占位格"：正常收起时就删了，热更新/异常时可能留下一个透明空格子（看不见但占着格子）
  Array.prototype.forEach.call(grid.querySelectorAll('.panel-slot'), function (s) {
    let owned = false;
    for (let i = 0; i < panelExpandStates.length; i++) if (panelExpandStates[i].slot === s) { owned = true; break; }
    if (!owned) { try { s.parentNode.removeChild(s); } catch (e) { wbWarn(e) } }
  });
  const cols = gridColsOf(grid);
  const kids = Array.prototype.filter.call(grid.children, function (n) {
    return n && n.classList && n.classList.contains('panel') && n.__meta;
  });
  if (!kids.length) return;
  for (let i = 0; i < kids.length; i++) {
    const m = kids[i].__meta;
    if ((Number(m.col) || 0) > 0 && !m.__autoPacked) return;   // 有手写坐标 = 设计好的布局，一个字都别动
  }
  const occ = Object.create(null);
  const mark = function (r, c, w, h, v) {
    for (let i2 = r; i2 < r + h; i2++) for (let j = c; j < c + w; j++) occ[i2 + ',' + j] = v;
  };
  const free = function (r, c, w, h) {
    for (let i2 = r; i2 < r + h; i2++) for (let j = c; j < c + w; j++) if (occ[i2 + ',' + j]) return false;
    return true;
  };
  const placed = [];
  let cursor = 0;   // 线性游标（行主序）——等价 CSS 稀疏自动流：每块从"上一块的位置"接着找
  for (let i = 0; i < kids.length; i++) {
    const meta = kids[i].__meta;
    const w = Math.max(1, Math.min(cols, Number(meta.w) || 2));
    const h = Math.max(1, Number(meta.h) || 2);
    for (let idx = cursor, guard = 0; guard < 10000; idx++, guard++) {
      const r = Math.floor(idx / cols), c = idx % cols;
      if (c + w > cols) { cursor = (r + 1) * cols; idx = cursor - 1; continue; }
      if (free(r, c, w, h)) {
        mark(r, c, w, h, 1);
        placed.push({ el: kids[i], meta: meta, r: r, c: c, w: w, h: h });
        cursor = idx;
        break;
      }
    }
  }
  // 补洞：某面板右侧、在它自己跨的每一行里都空着 ⇒ 拉到最后一列（宽度只影响显示，不写回 meta.w）
  for (let q = 0; q < placed.length; q++) {
    const it = placed[q];
    let ok = true;
    for (let rr = it.r; rr < it.r + it.h && ok; rr++) {
      for (let cc = it.c + it.w; cc < cols; cc++) if (occ[rr + ',' + cc]) { ok = false; break; }
    }
    if (!ok) continue;
    const grow = cols - it.c;
    if (grow > it.w) { mark(it.r, it.c, it.w, it.h, 0); it.w = grow; mark(it.r, it.c, it.w, it.h, 1); }
  }
  for (let z = 0; z < placed.length; z++) {
    const it = placed[z];
    it.meta.col = it.c + 1; it.meta.row = it.r + 1; it.meta.__autoPacked = 1;
    it.el.style.gridColumn = (it.c + 1) + ' / span ' + it.w;
    it.el.style.gridRow = (it.r + 1) + ' / span ' + it.h;
  }
}
function attachResize(wrap, meta) {
  // 8 个方向手柄：n/s/e/w/ne/nw/se/sw（透明热区，无可见角标）
  const HANDLES = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
  const handles = {};
  HANDLES.forEach(dir => {
    const h = el('div', 'panel-handle p-h-' + dir);
    h.title = '拖拽调整大小';
    wrap.appendChild(h);
    handles[dir] = h;
  });

  let drag = null;   // { dir, startX, startY, curW, curH, maxRows }

  // 当前网格总行数：所有面板占据的最大行范围（拖拽起点快照，作为高度上限）
  const gridRows = () => {
    const grid = document.getElementById('grid');
    if (!grid) return 1;
    const panels = grid.querySelectorAll('.panel');
    if (!panels.length) return 1;
    const rowH = panels[0].offsetHeight || 100;
    let maxBottom = 0;
    panels.forEach(p => { maxBottom = Math.max(maxBottom, p.offsetTop + p.offsetHeight); });
    return Math.max(1, Math.round(maxBottom / rowH));
  };

  const apply = (w, h) => {
    // ⚠ 必须保留显式锚点（meta.col/meta.row）：原来这里写死 `span N`，一拖就把面板变成"自动流"，
    //   整个场景重新洗牌（面板乱跳、留空洞、行数变多把所有面板压扁）——与 makePanel 里的写法保持一致。
    const col = Number(meta.col) || 0, row = Number(meta.row) || 0;
    // 宽度不能越过最后一列：越过会生出隐式列（按内容宽排）⇒ 整场比例全乱（renderer.js 里有同样的兜底告警）。
    const cols = gridColsOf(document.getElementById('grid'));
    const maxW = col ? Math.max(1, cols - col + 1) : cols;
    w = Math.max(1, Math.min(maxW, Math.round(w) || 1));
    h = Math.max(1, Math.round(h) || 1);
    wrap.style.gridColumn = (col ? col + ' / span ' : 'span ') + w;
    wrap.style.gridRow = (row ? row + ' / span ' : 'span ') + h;
    meta.w = w; meta.h = h;   // 记住，切换场景回来保持
  };

  const startDrag = (dir, e) => {
    e.preventDefault();
    e.stopPropagation();
    drag = {
      dir,
      startX: e.clientX,
      startY: e.clientY,
      curW: Math.min(meta.w || 2, GRID_COLS),
      curH: meta.h || 2,
      maxRows: gridRows()   // 快照总窗口行数，拖拽过程高度不超它
    };
    wrap.classList.add('resizing');
    // 对应方向的光标
    const cursors = {
      n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize',
      ne: 'nesw-resize', sw: 'nesw-resize', nw: 'nwse-resize', se: 'nwse-resize'
    };
    document.body.style.cursor = cursors[dir] || 'default';
  };

  HANDLES.forEach(dir => {
    handles[dir].addEventListener('mousedown', (e) => startDrag(dir, e));
  });

  // rAF 节流：保证拖拽丝滑（60fps 跟随鼠标，不卡顿）
  let raf = null;
  window.addEventListener('mousemove', (e) => {
    if (!drag || raf) return;
    raf = requestAnimationFrame(() => {
      raf = null;
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      // 每列/每行像素：走 gridCellW/H（面板自身尺寸为 0 时自动退回按网格实测），
      // 避免"分母是 0 ⇒ 一次轻拖跨好几格"（独立窗口里 AI 面板被拖成整行宽的真凶）
      const cellW = gridCellW(wrap);
      const cellH = gridCellH(wrap);
      let nextW = drag.curW, nextH = drag.curH;
      const d = drag.dir;
      // 整数格步进（CSS grid span 只支持整数）+ rAF 节流保证跟手不卡顿
      if (d.includes('e')) nextW = Math.round(drag.curW + dx / Math.max(cellW, 1));
      if (d.includes('w')) nextW = Math.round(drag.curW - dx / Math.max(cellW, 1));
      if (d.includes('s')) nextH = Math.round(drag.curH + dy / Math.max(cellH, 1));
      if (d.includes('n')) nextH = Math.round(drag.curH - dy / Math.max(cellH, 1));
      // 上限 = 总窗口大小（宽 ≤ 总列数，高 ≤ 总行数）；下限 = 1 格
      nextW = Math.max(1, Math.min(GRID_COLS, nextW));
      nextH = Math.max(1, Math.min(drag.maxRows, nextH));
      if (nextW !== drag.curW || nextH !== drag.curH) {
        drag.curW = nextW; drag.curH = nextH;
        apply(nextW, nextH);
      }
    });
  });

  window.addEventListener('mouseup', () => {
    if (!drag) return;
    if (raf) { cancelAnimationFrame(raf); raf = null; }
    drag = null;
    wrap.classList.remove('resizing');
    document.body.style.cursor = '';
    // 拖完立刻"整理"：这次改大小留下的空格子会被拉伸补掉（纯自动流场景，见 packAutoGrid）
    try { packAutoGrid(document.getElementById('grid')); } catch (e) { wbWarn(e) }
  });
}

// ══ 演示脱敏（2026-09-27 用户要求）：录屏时实例名/公网地址不该露全，点「眼睛」一键遮住中间 ══
// ⚠ 这里**必须是一个函数，不能是顶层 `const OA_MASK_KEY = '…'`**（2026-09-27 多画布那批改的）：
//   本文件是热更新的 —— 点 ⟳ 会在**同一个全局上下文**里把整份脚本重新求值一次，
//   顶层 const/let（以及**同名** var）会和上一次那份留下的词法绑定撞车 ⇒
//   "Identifier 'OA_MASK_KEY' has already been declared" ⇒ 整份脚本不执行、⟳ **静默失效**
//   （Chromium 对"脚本解析失败"不发 script.onerror，壳那边连"渲染器热更新失败"都不会报，最坑的一种坏法）。
//   函数声明可以重复求值（var 语义），所以 key 走函数取；**改这一处前先看 check-gui 第 4 项与多画布探针 ⑩**。
function oaMaskKey() { return 'oa-demo-mask'; }
function oaMasked() { try { return localStorage.getItem(oaMaskKey()) === '1'; } catch (e) { return false; } }
/** 把 example.com → 47.108.•••.••• */
function oaMaskIpHint(t) {
  return String(t == null ? '' : t).replace(/(\d{1,3}\.\d{1,3})\.\d{1,3}\.\d{1,3}/g, '$1.•••.•••');
}
/** 把 iZ2vcc7tgt0vdwyopm11mtZ (example.com) → iZ2vcc••••1mtZ (47.108.•••.•••) */
function oaMaskText(v) {
  if (!v) return v;
  const str = String(v);
  const m = str.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
  const head = (m ? m[1] : str).trim();
  const ip = m ? m[2] : '';
  const mid = (t) => (t.length > 10 ? t.slice(0, 6) + '••••' + t.slice(-4) : t);
  let out;
  if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(head)) out = oaMaskIpHint(head);
  else if (/^[A-Za-z0-9._-]{12,}$/.test(head)) out = mid(head);
  else out = head;   // 纯中文提示（如「未配置服务器」）原样，不遮
  if (ip) out += ' (' + oaMaskIpHint(ip) + ')';
  return out;
}
/** 极简线性眼睛：睁开=当前完整，带斜杠=当前已遮住 */
function oaEyeIcon(on) {
  const eye = '<path d="M1.7 10S4.9 5.5 10 5.5 18.3 10 18.3 10 15.1 14.5 10 14.5 1.7 10 1.7 10Z"/><circle cx="10" cy="10" r="2.1"/>';
  const slash = '<path d="M3.7 16.3 16.3 3.7"/>';
  return '<svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">' + eye + (on ? slash : '') + '</svg>';
}
/** 点眼睛：切换遮/显，立即应用，并写进 localStorage（另一个面板下次重绘会跟上） */
function oaToggleMask(btn, apply) {
  const on = !oaMasked();
  try { localStorage.setItem(oaMaskKey(), on ? '1' : '0'); } catch (e) { wbWarn(e) }
  btn.innerHTML = oaEyeIcon(on);
  btn.title = on ? '显示完整（当前已遮住）' : '遮住实例名/地址（录屏用）';
  apply();
}

// dash 已拆到 renderers-ops.js（2026-11-27 · M2，找它去那个文件）

// shell 已拆到 renderers-ops.js（2026-11-27 · M2，找它去那个文件）

// file（旧版）已删：2026-11-27 清死代码 —— 同 type 另一处注册在文件后部，后者一直覆盖这一份

// log 已拆到 renderers-ops.js（2026-11-27 · M2，找它去那个文件）

// combo 已拆到 renderers-ops.js（2026-11-27 · M2，找它去那个文件）

// ctl 已拆到 renderers-ops.js（2026-11-27 · M2，找它去那个文件）

// reserved 已拆到 renderers-ops.js（2026-11-27 · M2，找它去那个文件）

// wb-cards 已拆到 renderers-ops.js（2026-11-27 · M2，找它去那个文件）

// app-window 已拆到 renderers-ops.js（2026-11-27 · M2，找它去那个文件）

// flow 已拆到 renderers-flow.js（2026-11-27 · M2，找它去那个文件）

// view 已拆到 renderers-view.js（2026-11-27 · M2，找它去那个文件）

// msgflow 已拆到 renderers-msgflow.js（2026-11-27 · M2 解耦，找它去那个文件）

// chan 已拆到 renderers-chan.js（2026-11-27 · M2 解耦，找它去那个文件）

// channels 已拆到 renderers-social.js（2026-11-27 · M2，找它去那个文件）

// links 已拆到 renderers-social.js（2026-11-27 · M2，找它去那个文件）

// embed 已拆到 renderers-social.js（2026-11-27 · M2，找它去那个文件）

// ============ web（oa-ops 窗口6「网址 · 快捷监控」）：管理后台/教师端/家长端网址的实时状态监控（点击用系统浏览器打开） ============
// web 已拆到 renderers-quote.js（2026-11-27 · M2，找它去那个文件）

// market 已拆到 renderers-quote.js（2026-11-27 · M2，找它去那个文件）

// chart 已拆到 renderers-quote.js（2026-11-27 · M2，找它去那个文件）


// board 已拆到 renderers-quote.js（2026-11-27 · M2，找它去那个文件）
// 兼容保留：单市场渲染器（场景里不再直接使用 usboard 面板）
// usboard 已拆到 renderers-quote.js（2026-11-27 · M2，找它去那个文件）
// screen 已拆到 renderers-screen.js（2026-11-27 · M2，找它去那个文件）

// ---- 标题行里的按键：必须阻断指针事件 ----
// ★2026-10-13★ 面板标题行同时是**拖拽把手** ⇒ 塞进标题行的按钮不阻断 mousedown/pointerdown 的话，
//   事件会被把手吃掉，表现为"点了没反应"。原来只有素材管理面板里那份局部实现（wireHeadBtn），
//   现在提到公共工具（一处实现）：预览面板把功能按键并进标题行时也用它。
function wireHeadNoDrag(node) {
  if (!node) return node;
  ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'click', 'dblclick'].forEach(function (ev) {
    node.addEventListener(ev, function (e) { e.stopPropagation(); });
  });
  return node;
}

// ---- 暴露给外壳（renderer.js）的热更新接口 ----
// 面板渲染器与工具函数挂到 window 上；刷新场景时 renderer.js 会带时间戳重新加载本文件，
// 从而让 renderer 逻辑改动即时生效（不重载页面、不影响 harness webview 对话）。
window.APP_RENDER_UTILS = { el, mktColor, GRID_COLS, panelHead, makePanel, attachResize, packAutoGrid, gridColsOf, initScenarioTabBar, decorateScenarioIcons, wireHeadNoDrag };
window.APP_RENDERERS = renderers;

// ============ 左上角品牌区：悬停显示版本信息卡 ============
// ★版本契约★：本壳是围绕引擎的"内部实现"做的（DOM 属性 / localStorage 键 / 会话行结构…见项目信息 §18），
// 上游一改这些，壳不会崩但会**静默降级**（面板藏不住侧栏、钉会话失效、状态小字乱报）。
// 所以这里记一份"已验证过的引擎版本"：引擎版号与它不一致 → 品牌区小点变琥珀色 + 悬停卡里明确写出，
// 并在 console 留一行提示。**只提示、不阻塞启动**（升级后功能多数仍然可用，不该把人挡在门外）。
var ADAPTED_ENGINE = '0.2.2-rc.5';   // 2026-11-26 升到 0.2.2-rc.5
var engineMismatch = '';
// 为什么放在这个文件（而不是 renderer.js）：renderers.js 是**可热更新**的（标题栏 ⟳ 会重新执行它），
// 把"品牌区装饰 + 版本卡"放这里，改完点 ⟳ 就生效，不用重启 GUI。
// 幂等：index.html 里已有 .brand-tip 就用现成的；没有就建一个（这样旧 index.html 也能有版本卡）。
// 数据：优先走主进程 app:version（preload 的 app.getVersion，含 引擎/GUI/Electron/Chromium/Node 版本）；
// 若主进程还没重启（没有这个接口）→ 先用 navigator.userAgent 能拿到的信息，并提示重启后显示引擎版本，
// 之后 30 秒内每 3 秒重试一次（用户中途重启了也能自动补全，不用再点 ⟳）。
var brandTipRetry = null;
function decorateBrand() {
  try {
    const brand = document.querySelector('.brand');
    if (!brand) return;
    let tip = document.getElementById('brand-tip');
    if (!tip) {
      tip = document.createElement('span');
      tip.id = 'brand-tip';
      tip.className = 'brand-tip';
      tip.setAttribute('role', 'tooltip');
      tip.innerHTML =
        '<span class="brand-tip-line brand-tip-title">DSH 引擎 <b id="ver-engine">—</b></span>' +
        '<span class="brand-tip-line">工作台 GUI <b id="ver-gui">—</b></span>' +
        '<span class="brand-tip-line" id="ver-runtime">运行时 —</span>' +
        '<span class="brand-tip-line brand-tip-dim" id="ver-dir">引擎目录 —</span>';
      brand.appendChild(tip);
    }
    const set = (id, text) => { const el = document.getElementById(id); if (el && text) el.textContent = text; };
    const ua = String(navigator.userAgent || '');
    const electron = (ua.match(/Electron\/([\d.]+)/) || [])[1];
    const chrome = (ua.match(/Chrome\/([\d.]+)/) || [])[1];
    const fill = (v) => {
      if (!v || !(v.engine || v.cli || v.gui || v.electron)) return false;
      const vv = (x) => (x ? 'v' + x : '（未知）');
      set('ver-engine', vv(v.engine || v.cli));
      set('ver-gui', vv(v.gui || v.app));
      const rt = [];
      if (v.electron) rt.push('Electron ' + v.electron);
      if (v.chrome) rt.push('Chromium ' + v.chrome);
      if (v.node) rt.push('Node ' + v.node);
      set('ver-runtime', rt.join(' · ') || '运行时（未知）');
      let dir = '引擎目录 ' + (v.engineDir || '（未知）');
      // 引擎与 CLI 版本不一致 = "看起来正常其实错配"，直接标出来
      if (v.engine && v.cli && v.engine !== v.cli) dir += ' ⚠ CLI ' + v.cli;
      set('ver-dir', dir);
      // ★版本契约核对★：引擎换了版本 → 明确写出来（不阻塞，只提示 + 变琥珀色）
      if (v.engine && ADAPTED_ENGINE && v.engine !== ADAPTED_ENGINE) {
        engineMismatch = v.engine;
        set('ver-runtime', (rt.join(' · ') || '运行时') + '\n⚠ 本壳适配的是 v' + ADAPTED_ENGINE + '，引擎已是 v' + v.engine +
          '：若面板藏不住侧栏 / 切不到会话，跑 node scripts\\check-gui.mjs 看引擎接线，并对照 doc\\引擎升级与版本兼容清单.md');
        try { highlightEngineMismatch(true); } catch (e) { wbWarn(e) }
        try { console.warn('[工作台] 引擎版本 ' + v.engine + ' ≠ 本壳适配版本 ' + ADAPTED_ENGINE + '，跑 node scripts/check-gui.mjs 核对引擎接线（对照 doc/引擎升级与版本兼容清单.md）'); } catch (e) { wbWarn(e) }
      } else {
        engineMismatch = '';
        try { highlightEngineMismatch(false); } catch (e) { wbWarn(e) }
      }
      return true;
    };
    const tryFetch = () => {
      try {
        if (!window.app || typeof window.app.getVersion !== 'function') return false;
        window.app.getVersion().then(fill).catch(function () { });
        return true;
      } catch (e) { return false; }
    };
    if (!tryFetch()) {
      const rt = [];
      if (electron) rt.push('Electron ' + electron);
      if (chrome) rt.push('Chromium ' + chrome);
      set('ver-runtime', rt.join(' · ') || '运行时（未知）');
      set('ver-engine', '重启 GUI 后显示');
      set('ver-dir', '版本接口需重启一次 GUI（app:version）');
      // 有界重试（最多 10 次，每次 3 秒）：用户中途重启了 GUI 也能自动补上，不用再点 ⟳。
      // 用 setTimeout 递归而不是 setInterval：这是"启动期一次性补偿"，不是常驻定时器，
      // 也不会被 check-gui 的"渲染器定时器必须有 cleanup"规则误判（它不是面板定时器）。
      if (!brandTipRetry) {
        let n = 0;
        const retry = () => {
          if (tryFetch() || ++n > 10) { brandTipRetry = null; return; }
          brandTipRetry = setTimeout(retry, 3000);
        };
        brandTipRetry = setTimeout(retry, 3000);
      }
    }
  } catch (e) { wbWarn(e) }
}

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
//   左下角那个 DeepSeek 面板（面板 id `sr-site-bl`，同一个 chat.deepseek.com）**是同一个 webview 分区**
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
// ★导出一份给画布节点复用★（用它的地方：本文件上面 renderers.flow 里的 openWebAi）。
// 为什么多这一行：画布那节要的是"打开某个站点的窗口"，而站点表 / webview 分区 / 登录态 /
//   ⏏ 释放内存全在这一节里管着 —— 画布只认这个入口，不碰里面的细节。
// 为什么挂 window 而不是让画布直接调 webAiToggle：⟳ 会**重新求值整个文件**（页面上下文不变），
//   挂 window 上每次重跑都会被新函数覆盖、不会留旧闭包；画布那边取不到时**当场出提示**，不会静默失败。
window.__kunWebAiOpen = webAiToggle;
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
          // 已开着 → 再点收起；否则打开。判定/动作都在 webAiToggle 里（画布节点走的是同一个函数）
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

// ============ 标题栏右上角：把 emoji 按钮换成"线性浅灰图标" ============
// 为什么也放这里：改 index.html 要重启 GUI，而这个文件点 ⟳ 就重新执行 → 换图标立刻生效。
// 风格对齐"技能"按钮（16×16 内联 SVG、currentColor 继承 .tb-btn 的浅灰、悬停变亮）。
// 图标取"精简有代表性"：外观=月牙（深/浅色）、插件=插头、模型与提供方=芯片。
var TOOLBAR_ICONS = {
  'btn-theme':
    '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
    '<path d="M13.2 9.6A5.6 5.6 0 0 1 6.4 2.8a5.6 5.6 0 1 0 6.8 6.8Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
  'btn-plugins':
    '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
    '<path d="M6 2.6v2.2M10 2.6v2.2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>' +
    '<path d="M3.9 4.8h8.2v2.6a4.1 4.1 0 0 1-8.2 0V4.8Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>' +
    '<path d="M8 11.5v1.9" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
  'btn-models':
    '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
    '<rect x="4.6" y="4.6" width="6.8" height="6.8" rx="1.4" stroke="currentColor" stroke-width="1.3"/>' +
    '<rect x="6.9" y="6.9" width="2.2" height="2.2" rx="0.6" stroke="currentColor" stroke-width="1.2"/>' +
    '<path d="M6.6 2.6v2M9.4 2.6v2M6.6 11.4v2M9.4 11.4v2M2.6 6.6h2M2.6 9.4h2M11.4 6.6h2M11.4 9.4h2" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>',
};
function decorateToolbarIcons() {
  try {
    Object.keys(TOOLBAR_ICONS).forEach(function (id) {
      const btn = document.getElementById(id);
      if (!btn) return;
      if (btn.getAttribute('data-icon') === 'svg') return;   // 幂等：换过就不再动
      btn.innerHTML = TOOLBAR_ICONS[id];
      btn.setAttribute('data-icon', 'svg');
    });
  } catch (e) { wbWarn(e) }
}

// 引擎版本与"本壳适配版本"不一致时：小点转琥珀色（呼吸光效保留），一眼能看出"该核对一下了"
function highlightEngineMismatch(on) {
  try {
    const dot = document.getElementById('brand-dot');
    if (dot) dot.classList.toggle('brand-dot-warn', !!on);
    const brand = document.querySelector('.brand');
    if (brand) brand.title = on ? ('引擎版本与适配版本不一致：引擎 v' + engineMismatch + '，本壳适配 v' + ADAPTED_ENGINE) : '';
  } catch (e) { wbWarn(e) }
}

// ── 场景标签图标（外壳 renderer.js 里 ICONS 的"热更新版"）────────────────────
// 为什么放这里：`renderer.js` 是外壳，改它要重启应用；本文件随标题栏「⟳ 刷新」重载并重建。
// 这里按场景 id 覆写标签图标 ⇒ 换图标立刻生效，不必重启，两边写法保持一致即可。
// ⚠ 2026-11-13 起：这张表只放**需要品牌感 / 官方 logo**的手绘图（B站；命令/自我复盘/程序开发/本地电脑是内联 SVG）。
//   常规场景图标不要再往这里加 —— 去 renderer\scene-icons.js 登记（图标本体在 renderer\assets\icons\，
//   由 scripts\icon-library.mjs 从 Lucide 抓取），三层取用规则见下面的 decorateScenarioIcons。
// 2026-11-13 清理：抖音 / OA运维 / 同花顺 / 视频工作流 / DSH·GUI改造 / 设计杂活 / 工作台定制 这 7 个
//   已不在任何 scenarios\*.json 里的场景图标已删除（原来留着会让"这张表有什么"和"实际有哪些场景"对不上）。
var SCENARIO_ICONS = {
  // 胡闹的大肥鱼（pet，2026-11-27）：她自己的 Q 版立绘图标 —— 蓝毛小女仆 + 鲸鱼尾巴，图在 assets\pet-icon.png。
  // ⚠ 是**白底方形**（不是透明贴纸）：原图的白蕾丝/白肚皮与白底同色、且蕾丝上缘没有描边线，抠成透明后
  //   白蕾丝会缺一块、白肚皮会被判成背景 ⇒ 深色标签栏上"白色部分变成深色"。保留白底当应用图标最稳，
  //   圆角与描边环由 styles-skin.css 的 .tab-ico-img 给（B站那枚就是这一种），⛔ 不要加 tab-ico-svg 类。
  // ⚠ 这一条必须和 renderer.js 的 ICONS['pet'] 逐字一致，否则 ⟳ 会把它重写一遍（幂等靠比对内容）。
  // ⛔ scene-icons.js 的 MAP 已不再登记 'pet'：登记表只放 Lucide 库图标。
  'pet':
    '<img class="tab-ico-img" src="assets/pet-icon.png" width="17" height="17" alt="">',
  // 记忆（memory，2026-10-26）：与 renderer.js 的 NEURON_SVG 同一份
  'memory':
    '<svg width="17" height="17" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.7 4.5 8 2.9l4.4 1.7M3 8.4l.7-3.9M8 2.9l.4 5.2M12.4 4.6 8.4 8.1M8.4 8.1l3.8 3.4M8.4 8.1l-3.8 4.1M3 8.4l5.4-.3" stroke="#8fb4ff" stroke-width=".85" stroke-linecap="round" opacity=".6"/><circle cx="3.7" cy="4.5" r="1.45" fill="#8fb4ff"/><circle cx="8" cy="2.9" r="1.15" fill="#8fb4ff" opacity=".85"/><circle cx="12.4" cy="4.6" r="1.25" fill="#8fb4ff"/><circle cx="3" cy="8.4" r="1.05" fill="#8fb4ff" opacity=".8"/><circle cx="8.4" cy="8.1" r="1.85" fill="#f0a35e"/><circle cx="12.2" cy="11.5" r="1.15" fill="#8fb4ff" opacity=".85"/><circle cx="4.6" cy="12.2" r="1.05" fill="#8fb4ff" opacity=".8"/></svg>',
  // 2026-10-19「B站」：这里的内容是 innerHTML 插入 ⇒ 要写 <img> 标签（不是路径）
  'life': '<img src="assets/bilibili-icon.png" width="17" height="17" alt="" style="display:block">',
  // self-review：环形箭头（复盘/回顾）+ 文档页（与 renderer.js 的 REVIEW_SVG 同一份，两边保持一致）
  'self-review':
    '<svg width="17" height="17" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
    '<path d="M13.1 8A5.1 5.1 0 1 1 11.4 4.1" stroke="#8fb4ff" stroke-width="1.5" stroke-linecap="round"/>' +
    '<path d="M13.5 2.2v3h-3" stroke="#8fb4ff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<rect x="5.6" y="5.9" width="4.8" height="6.2" rx="1" fill="#8fb4ff" opacity=".85"/>' +
    '<rect x="6.9" y="7.6" width="2.2" height=".9" rx=".45" fill="#0b1220" opacity=".5"/>' +
    '<rect x="6.9" y="9.4" width="2.2" height=".9" rx=".45" fill="#0b1220" opacity=".5"/></svg>',
  // code-dev（程序开发，2026-10-22 新增）：代码尖括号 + 斜杠；与 renderer.js 的 CODE_SVG 是同一份。
  'code-dev':
    '<svg xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
    '<path d="M5.2 4.1 2 8l3.2 3.9" stroke="#8fb4ff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<path d="M10.8 4.1 14 8l-3.2 3.9" stroke="#8fb4ff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<path d="M9.2 2.8 6.8 13.2" stroke="#f0a35e" stroke-width="1.5" stroke-linecap="round"/></svg>',
    // pc-cleanup（电脑清理，2026-10-06 新增）：用量环 —— "分区占用"的意象；与 renderer.js 的 CLEAN_SVG 是同一份。
    'pc-cleanup':
      '<svg xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
      '<circle cx="8" cy="8" r="5.4" stroke="#8fb4ff" stroke-width="1.7" opacity=".35"/>' +
      '<path d="M8 2.6a5.4 5.4 0 0 1 5.2 4" stroke="#f0a35e" stroke-width="1.7" stroke-linecap="round"/>' +
      '<circle cx="8" cy="8" r="1.7" fill="#8fb4ff"/></svg>',
};
// ============ 电脑清理场景：磁盘分区面板（C / D / E / F 四个分区的大小）============
// 数据：宿主 IPC app.sys.disks()（main.js 用 fs.statfsSync 只读算总量/剩余）。
// ⚠ 缺这个命名空间 = 主进程还是旧的（本次动的就是 main.js/preload.js）⇒ 要**重启一次 GUI** 才有实时读数；
//   没重启前面板显示提示而不是空白（面板代码本身是 ⟳ 热更新的）。
// 危险度配色：<70% 绿 · 70~89% 黄 · ≥90% 红 —— 一眼看出哪个盘该清。
// 2026-10-10 美化 + 占满：顶部总览条（总量/已用/剩余/最紧张）+ 四张"占比环"卡 + 底部图例，
//   网格改成 `auto 1fr 1fr auto` 撑满整格 —— 老版是 `align-content:start`，内容堆在顶上、下半格全空。
// pc-drives 已拆到 renderers-pc.js（2026-11-27 · M2，找它去那个文件）
// pc-toplarge 已拆到 renderers-pc.js（2026-11-27 · M2，找它去那个文件）

// ② 可清理体检：常扫的缓存/临时位置逐项体积，一眼看出哪里又长回来了。
// ⚠ 2026-10-10 用户定：**清理直接删除，不要"清理暂存"这一步**（原来那块面板已废）。
// pc-junk 已拆到 renderers-pc.js（2026-11-27 · M2，找它去那个文件）

// ③ 清理台账：历次清了什么、释放多少、累计多少
// ⚠ 这里必须写成显式 `return () => stop()`：check-gui 第 4 项是按"本渲染器 → 下一个 renderers[...]"
//   切片去找 cleanup 形状的，而 pc-ledger 后面隔着几千行无关代码（里面有 setInterval），
//   简写形式会被误判成"用了定时器却不返回 cleanup"。
// pc-ledger 已拆到 renderers-pc.js（2026-11-27 · M2，找它去那个文件）

// ── 场景标签图标：三层取用 + 撞车自检（2026-11-13 重写）──────────────────────────
// 原来只遍历 SCENARIO_ICONS 的键 ⇒ **没登记的场次外壳会一律画成 🧩**，「胡闹的大肥鱼」和「社交」
// 就顶上了同一枚图标。现在改成遍历**所有标签**，按三层取：
//   ① renderers.js 的 SCENARIO_ICONS（手绘 SVG / 官方 logo，带品牌感的都在这儿，优先）
//   ② renderer\scene-icons.js 的登记表（→ renderer\assets\icons\*.svg，Lucide 图标库）
//   ③ 兜底池：没登记的场次领一个**没被占用**的库图标（两枚图绝不撞）
// 三层都没有才保留外壳画的 emoji（不留空白位）。幂等仍按"比对内容"：内容变了才重写。
function decorateScenarioIcons() {
  try {
    var lib = window.WB_SCENE_ICONS;
    var taken = {};   // 本次已被占用的库图标名（先把登记表里的全算上 ⇒ 兜底结果与标签顺序无关）
    if (lib && lib.map) Object.keys(lib.map).forEach(function (k) { if (lib.map[k]) taken[lib.map[k]] = true; });
    var hasOwn = Object.prototype.hasOwnProperty;
    var tabs = document.querySelectorAll('#scenario-tabs .tab');
    for (var i = 0; i < tabs.length; i++) {
      var ico = tabs[i].querySelector('.tab-ico');
      if (!ico) continue;
      var id = tabs[i].dataset ? tabs[i].dataset.scId : '';
      var html = (id && hasOwn.call(SCENARIO_ICONS, id)) ? SCENARIO_ICONS[id] : '';
      if (!html && lib) html = lib.markupOf ? lib.markupOf(id) : '';
      if (!html && lib && lib.pickUnused) {
        // 只有"还没画过图标"的标签才领兜底：外壳已经画上去的 <img>（引擎那条的鲸鱼、
        // 抖音这些官方 logo）不能被兜底冲掉，否则一 ⟳ 就把品牌图标换没了。
        if (ico.querySelector('img, svg')) continue;
        var pick = lib.pickUnused(taken);
        if (pick) { taken[pick] = true; html = lib.markup(pick); }
      }
      if (!html) continue;
      // 幂等靠"比对内容"：原来只记一个 'svg' 标记 ⇒ 同一个 id 换了新图标（新 SVG / 换成图片）后，
      // ⟳ 会被这个标记挡住、永远不更新（用户换了图标却看不见变化）。现在把上次写进去的内容存在
      // data-icon 里，内容变了才重写 —— 既幂等（重复调用不闪），又能跟着改。
      if (ico.getAttribute('data-icon') === html) continue;
      ico.innerHTML = html;
      ico.setAttribute('data-icon', html);
      ico.style.opacity = '1';   // emoji 那套 14px / opacity .85 的样式对 SVG/图片不适用
    }
  } catch (e) { wbWarn(e) }
}

// ── 场景标签栏：拖拽换位（浏览器标签页那种丝滑）+ 未激活标签收成图标 ─────────────────────
// 分工：标签 DOM 由外壳 renderer.js 建（改外壳要重启 GUI），**交互在这一层** ⇒ 随 ⟳ 重载，调手感不必重启。
// 外壳建完标签调一次 initScenarioTabBar({ nav, persist, pinnedIds }) 即可。
// 稳定性要点（几条都是"会真出事"的）：
//   ① 用**指针事件 + setPointerCapture**，不用 HTML5 DnD：幽灵图丑、落点时机不可控、和 click 抢事件；
//   ② 拖动超过阈值 ⇒ 这一次的 click 在 capture 阶段就被吞掉 ⇒ **拖标签绝不会误切场景**（老实现就有这毛病）；
//   ③ 落位用"占位格 + 其它标签 FLIP 位移"，被拖的标签脱流跟着指针走 ⇒ 视觉上就是浏览器标签在让位；
//   ④ 幂等：容器上记 data-tabbar 版本，⟳ 重复调用只重排状态、不叠加监听；
//   ⑤ 顺序**只报给外壳**（外壳交主进程存），这一层自己不存 —— 单一权威在 main.js，避免两份顺序打架。
var TABBAR_VERSION = 'tabs-2026-09-26.1';
var TAB_COLLAPSED_W = 33;   // 收起后只留图标：17px 图标 + 7px×2 内边距 + 2px 边框

function tabListOf(nav) {
  return Array.prototype.filter.call(nav.children, function (n) {
    return n && n.classList && n.classList.contains('tab');
  });
}

/** 落点 → 目标下标（**纯函数**，只吃 rect 数字 ⇒ 好单测）。
 *  规则与浏览器一致：从左往右，第一个"中心点在指针右侧"的标签就是插入点；都不满足则插到末尾。 */
function tabDropIndex(rects, dropX) {
  for (var i = 0; i < rects.length; i++) {
    if (dropX < (rects[i].left + rects[i].right) / 2) return i;
  }
  return rects.length;
}

/** 固定组规则（场景 json 里 "first": true）：它们永远排在最前 ——
 *  拖固定标签 ⇒ 只能在自己那一组内换位；拖别的标签 ⇒ 插不到固定组前面。
 *  纯函数，好单测；这条就是"顺序不会乱"的关键。 */
function tabClampTarget(target, dragIsPinned, fixedCount) {
  if (dragIsPinned) return Math.min(target, fixedCount);
  return Math.max(target, fixedCount);
}

/** 其它标签要平移时用 FLIP 补动画：先记位置 → 改 → 用 transform 抵消跳变 → 下一帧放开。 */
function flipNav(nav, mutate) {
  var tabs = tabListOf(nav);
  // 先把在飞的 FLIP transform 清干净（拖得快时上一个动画还没结束，叠加起来会抖）
  tabs.forEach(function (t) { t.style.transition = 'none'; t.style.transform = ''; });
  void nav.offsetWidth;   // 强制回流：让上面的清理落定，下面的 before 才是干净的位置
  var before = tabs.map(function (t) { return t.getBoundingClientRect().left; });
  mutate();
  var after = tabs.map(function (t) { return t.getBoundingClientRect().left; });
  tabs.forEach(function (t, i) {
    var d = before[i] - after[i];
    if (!d || Math.abs(d) < 0.5) return;
    t.style.transition = 'none';
    t.style.transform = 'translateX(' + d + 'px)';
    requestAnimationFrame(function () {
      t.style.transition = '';
      t.style.transform = '';
    });
  });
}

/** 收起 / 展开：激活的、鼠标悬停的、正在拖的**始终展开**，其余只留图标。 */
function applyTabCollapse(nav, keepOpen) {
  tabListOf(nav).forEach(function (t) {
    var open = t === keepOpen || t.classList.contains('active') || t.classList.contains('tab-dragging');
    t.classList.toggle('tab-collapsed', !open);
  });
}

/** 量"展开时的自然宽度"与"文字宽度"，存成 CSS 变量 —— 两端都是 px，width / max-width 才可过渡
 *（悬停展开之所以丝滑，靠的就是这个：上游标签宽度在动画，后面的标签每帧跟着重排，不需要 JS 逐帧）。 */
function measureTabWidths(nav) {
  var tabs = tabListOf(nav);
  tabs.forEach(function (t) {
    t.classList.remove('tab-collapsed');
    t.style.removeProperty('--tab-w');
    t.style.removeProperty('--label-w');
  });
  tabs.forEach(function (t) {
    var w = Math.ceil(t.getBoundingClientRect().width);
    if (w > 0) t.style.setProperty('--tab-w', (w + 1) + 'px');
    var lab = t.querySelector('.tab-label');
    if (lab) {
      var lw = Math.ceil(lab.scrollWidth);
      if (lw > 0) t.style.setProperty('--label-w', lw + 'px');
    }
    t.style.setProperty('--tab-cw', TAB_COLLAPSED_W + 'px');
  });
}

function initScenarioTabBar(opts) {
  opts = opts || {};
  var nav = opts.nav || document.getElementById('scenario-tabs');
  if (!nav) return null;
  if (nav.getAttribute('data-tabbar') === TABBAR_VERSION) {   // 幂等：⟳ 只重排状态，不叠加监听
    measureTabWidths(nav);
    applyTabCollapse(nav);
    return null;
  }
  nav.setAttribute('data-tabbar', TABBAR_VERSION);
  measureTabWidths(nav);

  var pinnedIds = opts.pinnedIds || [];
  var isPinned = function (t) { return pinnedIds.indexOf(t.dataset.scId) >= 0; };
  var pinnedCountExcept = function (t) {
    return tabListOf(nav).filter(function (x) { return x !== t && isPinned(x); }).length;
  };
  var drag = null, suppressClick = false, suppressTimer = null;

  // ---- 悬停丝滑展开（事件委托：标签重建也不用重绑）----
  nav.addEventListener('mouseover', function (e) {
    var t = e.target && e.target.closest ? e.target.closest('.tab') : null;
    if (t && t.parentNode === nav) applyTabCollapse(nav, t);
  });
  nav.addEventListener('mouseout', function (e) {
    var t = e.target && e.target.closest ? e.target.closest('.tab') : null;
    if (!t || t.parentNode !== nav) return;
    var to = e.relatedTarget;
    if (to && t.contains(to)) return;      // 在标签内部挪动不算移出
    applyTabCollapse(nav);
  });

  // ---- 拖动换位 ----
  var beginDrag = function () {
    var t = drag.tab;
    // 尺寸/起点一律用 offset*（相对 nav，且**不含 transform**）—— 用 getBoundingClientRect 的话，
    // 上一次 FLIP 还在飞时会把 transform 偏移算进来，拖动中就会跳。
    drag.width = t.offsetWidth; drag.height = t.offsetHeight;
    drag.startLeft = t.offsetLeft;
    drag.startTop = t.offsetTop;
    var ph = el('div', 'tab-placeholder');
    ph.style.width = drag.width + 'px';
    ph.style.height = drag.height + 'px';
    nav.insertBefore(ph, t);          // 占位格替它占住原位置
    drag.ph = ph;
    t.classList.add('tab-dragging');  // 脱流，跟着指针走
    t.style.position = 'absolute';
    t.style.width = drag.width + 'px';
    t.style.height = drag.height + 'px';
    t.style.left = drag.startLeft + 'px';
    t.style.top = drag.startTop + 'px';
    nav.classList.add('tabs-dragging');
    drag.started = true;
    drag.curTarget = -1;
    applyTabCollapse(nav, t);
  };

  var placeTarget = function (target) {
    var others = tabListOf(nav).filter(function (x) { return x !== drag.tab; });
    flipNav(nav, function () {
      if (target >= others.length) nav.appendChild(drag.ph);
      else nav.insertBefore(drag.ph, others[target]);
    });
  };

  var edgeScroll = function (clientX) {
    var nr = nav.getBoundingClientRect();
    var max = nav.scrollWidth - nav.clientWidth;
    if (max <= 0) return;
    if (clientX < nr.left + 30) nav.scrollLeft = Math.max(0, nav.scrollLeft - 8);
    else if (clientX > nr.right - 30) nav.scrollLeft = Math.min(max, nav.scrollLeft + 8);
  };

  var onDown = function (e) {
    if (e.button !== 0) return;
    var t = e.target && e.target.closest ? e.target.closest('.tab') : null;
    if (!t || t.parentNode !== nav) return;
    if (e.target.closest('.tab-detach')) return;         // ⧉ 有自己的逻辑
    if (tabListOf(nav).some(function (x) { return x.classList.contains('tab-dragging'); })) return;  // 上一次还没落位
    drag = { tab: t, id: e.pointerId, startX: e.clientX, startY: e.clientY, started: false, scrollAt: nav.scrollLeft };
    try { t.setPointerCapture(e.pointerId); } catch (err) { wbWarn(err) }
  };

  var onMove = function (e) {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.started) {
      if (Math.abs(e.clientX - drag.startX) < 5 && Math.abs(e.clientY - drag.startY) < 5) return;  // 5px 内算点击
      beginDrag();
    }
    if (e.cancelable) e.preventDefault();
    var scrollDelta = nav.scrollLeft - drag.scrollAt;
    drag.tab.style.left = (drag.startLeft + (e.clientX - drag.startX) + scrollDelta) + 'px';
    // 落点判定：用 offsetLeft/offsetWidth（**不含 transform**，且是内容坐标）——
    // 用 rect 的话，FLIP 动画在飞时会把 transform 偏移算进去 ⇒ 占位格在拖动中乱跳。
    var nr = nav.getBoundingClientRect();
    var dropX = e.clientX - (nr.left + nav.clientLeft) + nav.scrollLeft;
    var others = tabListOf(nav).filter(function (x) { return x !== drag.tab; });
    var rects = others.map(function (x) {
      return { left: x.offsetLeft, right: x.offsetLeft + x.offsetWidth };
    });
    var target = tabClampTarget(tabDropIndex(rects, dropX), isPinned(drag.tab), pinnedCountExcept(drag.tab));
    if (target !== drag.curTarget) { drag.curTarget = target; placeTarget(target); }
    edgeScroll(e.clientX);
  };

  var onUp = function (e) {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.started) { drag = null; return; }   // 没拖动 ⇒ 放行 click（正常切场景）
    var t = drag.tab, ph = drag.ph;
    // 立刻标记"这次 click 不算数"：click 紧跟在 pointerup 之后就来，不能等动画结束
    suppressClick = true;
    if (suppressTimer) clearTimeout(suppressTimer);
    suppressTimer = setTimeout(function () { suppressClick = false; }, 500);
    drag = null;
    // 落位动画：从当前位置滑到占位格（offsetLeft 同样是内容坐标，不受滚动/transform 影响）
    t.style.transition = 'left .16s cubic-bezier(.2,.8,.2,1), transform .16s ease';
    t.style.left = ph.offsetLeft + 'px';
    setTimeout(function () {
      nav.insertBefore(t, ph);                     // 按占位格的位置插回 DOM（= 新顺序）
      t.classList.remove('tab-dragging');
      ['position', 'width', 'height', 'left', 'top', 'transition', 'zIndex'].forEach(function (k) { t.style.removeProperty(k); });
      if (ph.parentNode) ph.parentNode.removeChild(ph);
      nav.classList.remove('tabs-dragging');
      measureTabWidths(nav);
      applyTabCollapse(nav);
      if (typeof opts.persist === 'function') {
        try {
          opts.persist(tabListOf(nav).map(function (x) { return x.dataset.scId; }).filter(Boolean));
        } catch (err) { wbWarn(err) }
      }
    }, 170);
  };

  // 拖动过的那一次点击要吞掉（capture 阶段抢在外壳的 click 处理之前），否则"拖标签 = 顺带切场景"
  nav.addEventListener('click', function (e) {
    if (!suppressClick) return;
    e.stopPropagation();
    e.preventDefault();
  }, true);

  nav.addEventListener('pointerdown', onDown);
  nav.addEventListener('pointermove', onMove);
  nav.addEventListener('pointerup', onUp);
  nav.addEventListener('pointercancel', onUp);
  applyTabCollapse(nav);
  return { version: TABBAR_VERSION, refresh: function () { measureTabWidths(nav); applyTabCollapse(nav); } };
}

// ---------- 会话列「铺满窗口」（场景 0 与各场景面板共用，2026-09-20 第三波）----------
// 需求原文：「现在会话又变窄了，修改一下自适应窗口的宽度，包括每个场景窗口里的 ai 会话」。
//
// ★真因（隐藏探针 `_排查脚本存档\probe-chat-width` 实测，别再靠猜）★
//   引擎 0.1.6 这条链是：会话列 = `[data-chat-flow]`（class 形如 `Rpcr1W_column`，
//   `max-width: var(--dsh-chat-content-width)`）；输入卡 = `[data-composer-card]`
//   （`max-width: var(--dsh-composer-card-max-width)`）。
//   两个变量都是**就地算**的 calc：clamp(680px, **声明它的那个元素自己的宽度** × 64%, 920px)。
//   实测 1666 宽窗口：框架内联 grid = `280px minmax(0px, 1fr) 0px` ⇒ 中列 1386 ⇒ 会话列 1386×0.64 = 887px、
//   输入卡 919px——两边各空 250px，正是用户截图里那条"又变窄了"。
//   ⚠ 老办法「把 --dsh-chat-content-width 写在 [data-phase] 上」在本版**必然失效**，两个原因：
//     ① 变量是就地算的：写在别的元素上，算出来的百分比不是会话列自己的宽度；
//     ② 本版 `[data-phase]` **不是**会话相位容器（实测全页只有 2 个，是连接状态小圆点按钮）；
//        会话列真正的锚点是 `[data-chat-flow]`。老代码拿 [data-phase] 兼作"中心列探测器"，
//        靠 `||` 兜底才没一起崩，但宽度那条早就空转了。
//     ③ 变量在**声明它的元素**上求值一次就定死 ⇒ 只改框架层，列自己那层（.embeddedBody）声明会盖掉它。
//
// 做法：三重，任何一条单独生效都能铺满，互不冲突（都是幂等的）：
//   ① 直接盖 `max-width`（不依赖任何变量，最稳）：列与输入卡都写成「父层内容盒 − 16px」——
//     父层内边距不同（会话列 32px / 输入卡 16px），于是自动得到"输入卡比列宽 32px"这个引擎原设计比例，
//     两侧留白也从实测的 250px 收到 20~40px（见下面两个常量的注释：数字是量出来的，别凭感觉改）。
//   ② 从列/输入卡一路往上（含 html/body）**逐层**内联 !important 写这两个变量 ⇒ 消息气泡、
//      markdown、审批面板等"读变量"的地方一起铺开，并压过更上层（:root/.body/.embeddedBody）的声明；
//   ③ CSS 里再写一份同样的规则，作为 JS 没跑起来时的兜底。
// 想更宽/更窄只改下面两个字符串；想彻底还原就把 HARNESS_WIDE_CSS / HARNESS_WIDE_PIN_JS 从两处链路里摘掉。
// ⚠ 这两个数是**实测调出来的**（probe-chat-width 的 before/after）：
//   会话列 `.column` 的父层自己带 32px 内边距，输入卡的父层（composer root）只带 16px ——
//   所以两边同写 `calc(100% - 16px)` 时，恰好得到「输入卡比会话列宽 32px」＝引擎原设计的关系
//   （原设计 887 / 919 就是差 32），同时各自还留 ≥8px 兜底留白（父层没内边距时也不会贴边）。
//   一开始给列写 32px 时是这个结果：列 1560 / 卡 1608，两侧留白 48 vs 24 不对称 —— 别改回去。
var HARNESS_WIDE_COL = 'calc(100% - 16px)';    // 会话列：父层内容盒 − 16px
var HARNESS_WIDE_CARD = 'calc(100% - 16px)';   // 输入卡：父层内容盒 − 16px（父层内边距更小 ⇒ 卡比列宽 32px）
var HARNESS_WIDE_CSS = [
  '[data-chat-flow] { max-width: ' + HARNESS_WIDE_COL + ' !important; }',
  '[data-composer-card] { max-width: ' + HARNESS_WIDE_CARD + ' !important; }',
  // 兜底：万一某版把这两个变量声明在别的层上，也一起压掉。CSS module 的类名 = 哈希_局部名（实测
  // `Rpcr1W_column` / `nrbKnG_card`），所以 `[class*=...]` 这种子串匹配是可靠的。
  '[class*="embeddedBody"], [class*="column"] { --dsh-chat-content-width: ' + HARNESS_WIDE_COL +
  ' !important; --dsh-composer-card-max-width: ' + HARNESS_WIDE_CARD + ' !important; }'
].join('\n');
// ②的 JS 版：列/输入卡自身 + 祖先链逐层写变量，并**自维持**（宿主只投几次，页面重渲染后自己纠回来）。
// 返回给宿主看的实测小字：「1列 1576/1592px」= 铺满了几列 · 列宽 / 可用宽。
// 判读：两者只差十几像素（正是我们留的那 16px）= 已铺满；还差几百像素 = 没铺上（多半引擎换版、锚点没了）。
// ⚠ 自维持定时器带 window 级守卫：宿主每 1.5 秒重注入一次（连续 30 秒），不守卫就会攒出几十个循环。
var HARNESS_WIDE_PIN_JS = `(() => {
  var COL = ${JSON.stringify(HARNESS_WIDE_COL)}, CARD = ${JSON.stringify(HARNESS_WIDE_CARD)};
  // 2026-11-20 卡顿治理：同值不写（沿祖先链每轮 setProperty 会不停制造 style mutation），间隔 2s → 5s，
  //   隐藏场景（__kunActive=false）直接跳过。
  var setIf = function (el, prop, val) {
    try {
      if (el.style.getPropertyValue(prop) === val && el.style.getPropertyPriority(prop) === 'important') return;
      el.style.setProperty(prop, val, 'important');
    } catch (e) { window.__kunErr = e; }
  };
  var pinOnce = function () {
    if (window.__kunActive === false) return '0列 0/0px';
    var layers = 0;
    var pin = function (el) {
      while (el && el.nodeType === 1) {
        try {
          setIf(el, '--dsh-chat-content-width', COL);
          setIf(el, '--dsh-composer-card-max-width', CARD);
        } catch (e) { wbWarn(e) }
        layers++; el = el.parentElement;
      }
    };
    var cols = document.querySelectorAll('[data-chat-flow]');
    for (var i = 0; i < cols.length; i++) { setIf(cols[i], 'max-width', COL); pin(cols[i]); }
    var cards = document.querySelectorAll('[data-composer-card]');
    for (var j = 0; j < cards.length; j++) { setIf(cards[j], 'max-width', CARD); pin(cards[j]); }
    var c0 = cols[0], pw = 0, w = 0;
    // ⚠ 分母必须是"可用宽"＝父层**内容盒**（clientWidth 去掉左右内边距），不能用父层 border box：
    //    max-width 里的 % 就是对这个内容盒算的。实测父层 border box 1656 / 内容盒 1592 / 列 1576 ⇒ 只差 16px。
    if (c0) {
      try {
        w = c0.getBoundingClientRect().width;
        var p = c0.parentElement || c0, cs = null;
        try { cs = getComputedStyle(p); } catch (e2) { wbWarn(e2) }
        pw = p.clientWidth - ((cs && parseFloat(cs.paddingLeft)) || 0) - ((cs && parseFloat(cs.paddingRight)) || 0);
      } catch (e) { wbWarn(e) }
    }
    return { cols: cols.length, cards: cards.length, layers: layers, w: Math.round(w), pw: Math.round(pw) };
  };
  var r = pinOnce();
  try { if (!window.__kunWideTimer) window.__kunWideTimer = setInterval(pinOnce, 5000); } catch (e) { wbWarn(e) }
  return r.cols + '列 ' + r.w + '/' + r.pw + 'px';
})()`;
// 场景 0 = index.html 里的 #harness-webview：**引擎原生界面，设计上不做任何精简注入**（不隐藏侧栏/顶栏），
// 所以这里只投"铺满"这一件事（CSS 兜底 + JS 逐层压变量），别的布局一律不动。
// ⚠ 只作用于 #harness-webview；各场景面板（oa-ai / site-ai / mk-chat）走的是本文件里的
//   HARNESS_CHAT_CSS + HARNESS_FIX_JS 那条独立链路，两条链路共用上面这组常量，但互不干扰。
var HARNESS_MAIN_WIDE_CSS = HARNESS_WIDE_CSS;
function widenMainHarnessView() {
  try {
    var wv = document.getElementById('harness-webview');
    if (!wv) return;
    var apply = function () {
      try {
        var p = wv.insertCSS(HARNESS_MAIN_WIDE_CSS);
      
        if (p && p.catch) p.catch(function () { /* 页面还没就绪，后面还有补投 */ });
      } catch (e) { wbWarn(e) }
      // JS 那一半：既压变量又量宽度；页面没就绪时 executeJavaScript 会 reject，忽略即可。
      try {
        var q = wv.executeJavaScript(HARNESS_WIDE_PIN_JS);
        if (q && q.catch) q.catch(function () { /* 同上 */ });
      } catch (e) { wbWarn(e) }
    };
    apply();
    if (wv.getAttribute('data-wide-hook') !== '1') {
      wv.setAttribute('data-wide-hook', '1');
      // 冷启动时引擎要十几秒才渲染完，靠这两个事件在页面真正加载时补投
      try { wv.addEventListener('dom-ready', apply); } catch (e) { wbWarn(e) }
      try { wv.addEventListener('did-finish-load', apply); } catch (e) { wbWarn(e) }
    }
    // SPA 渲染晚于 did-finish-load：再补两次（重复插入同一条 CSS 无害）
    setTimeout(apply, 1500);
    setTimeout(apply, 4000);
  } catch (e) { wbWarn(e) }
}

// ── 底部菜单栏收进顶栏（2026-09-20，用户要求）──────────────────────────────
// 需求原文：「把场景下面的菜单 有个序号开关移到最顶的菜单栏，下面的菜单栏不要了以便于节省空间，
//            最下面的窗口下边框向下扩展占满原来的下部菜单」。
// 底部那条 `#scenario-footer`（「菜单」+「序号：开/关」）里只有一个开关，却占了一整条 40px 的横条；
// 把开关搬到顶栏、底栏整个删掉，`#grid` 是 `flex: 1; min-height: 0`，底栏一走它自动向下撑满
// （`#scenario-view` 的 10px 内边距保留，和左右上一致）→ 最下排面板的下边框就落到原底栏的位置。
//
// 为什么放 renderers.js（而不是改 index.html / renderer.js）：本文件随标题栏「⟳」重载 ⇒ **点 ⟳ 就生效，
// 不必重启 GUI**；改 `index.html` / `renderer.js` 是外壳，必须重启。与上面 decorateBrand /
// decorateScenarioIcons 同一个理由（renderer.js 里的注释也写着这条）。
// ⚠ 只**搬节点**、不新建按钮：renderer.js 里 `#sf-badges` 的 click 监听绑在按钮本体上，
//   `applyBadges()` 也是按 id 找它写文字（『序号：开/关』）——同一个节点搬过去，监听与文字更新都跟着走，
//   renderer.js 一行都不用改（改它就等于要重启）。幂等：重复执行只是再确认一次位置。
function moveSceneToggleToTopbar() {
  try {
    const btn = document.getElementById('sf-badges');
    if (btn) {
      const controls = document.querySelector('#titlebar .titlebar-controls');
      if (controls && !controls.contains(btn)) {
        btn.classList.remove('sf-btn');                       // 底栏的样式换成顶栏按钮的样式
        btn.classList.add('tb-btn', 'tb-tools', 'tb-badges');
        btn.title = '显示/隐藏窗口序号徽标（原底部菜单，已收进顶栏）';
        const ref = document.getElementById('btn-refresh');   // 排在「⟳ 刷新当前场景」右边（同为场景级操作）
        if (ref && ref.parentNode === controls) controls.insertBefore(btn, ref.nextSibling);
        else controls.insertBefore(btn, controls.firstChild);
        // 亮不亮跟着文字走（renderer.js 的 applyBadges 只改文字，不给状态）：开=高亮，关=普通
        const sync = function () {
          try { btn.dataset.on = /开/.test(btn.textContent) ? '1' : '0'; } catch (e) { wbWarn(e) }
        };
        sync();
        btn.addEventListener('click', function () { setTimeout(sync, 0); });
      }
    }
    const footer = document.getElementById('scenario-footer');   // 底栏整个不要了
    if (footer && footer.parentNode) footer.parentNode.removeChild(footer);
  } catch (e) { wbWarn(e) }
}

/**
 * 2026-10-24（宿主：「把序号外观远程控制 放在⋯里」）——
 * 把这三个顶栏按钮藏起来（**只加 class，不删节点**）：
 *   ① renderer.js 的点击监听、`applyBadges()` 的文字同步都绑在节点本身上 ⇒ 节点必须留着；
 *   ② ⋯ 菜单里那三行就是替宿主 .click() 这个隐藏按钮 ⇒ 点一次走的是原来同一套逻辑，零改动；
 *   ③ 幂等：反复调用只是再确认一次 class。id 找不到（老外壳）就安静跳过。
 */
function hideMovedTopbarButtons() {
  try {
    ['btn-remote', 'btn-theme', 'sf-badges'].forEach(function (id) {
      var b = document.getElementById(id);
      if (!b) return;
      b.classList.add('tb-moved');
      b.setAttribute('data-moved-to', 'more-menu');
    });
  } catch (e) { wbWarn(e) }
}

/**
 * 自动装标签栏交互（不需要外壳配合）。
 * 为什么要这一段：外壳 renderer.js 里那次调用要**重启 GUI** 才生效，而热更新只重跑本文件。
 * 于是这里自己兜底：
 *   ① 把老外壳给标签设的 HTML5 `draggable` 摘掉 —— 它的 dragstart/drop 监听还在，但 draggable=false
 *      之后 dragstart 永远不会触发 ⇒ 老 DnD 自动失效，不会和新指针拖拽抢事件；
 *   ② 顺序照样能存：新外壳走主进程（setSceneOrder），老外壳退回 localStorage 的老 key
 *      （老外壳开机就读这个 key，所以**重启也不会复位**）。
 * 开机时标签可能还没建出来（外壳 init 是异步的）⇒ 由下面的轻量轮询补上，装好即停。
 */
// ===== 场景标签「正在工作」光效（2026-09-29 立；用户要求：场景的 AI 在跑要发光，它派子代理时也要亮）=====
// 数据源（不用动 main.js / preload.js，纯读文件）：
//   <DSH_HOME>\storages\session_projcache\sessions\<会话id>.json —— 引擎**按会话**实时写的状态缓存（明文 JSON）。
//   判定字段：record.rows.sessionStats.val.openStep（有值 = 有一步正开着 = 真在跑）+ pendingCalls（有在飞的工具调用）。
//   为什么不用"日志文件时间"：一次 LLM 步可能好几分钟不落盘，时间法会闪；openStep 全程为真。
//   （2026-09-29 实测：全机唯一在跑的会话 openStep={"turn":24,"step":13,…}，其余 171 条全是 null。）
//   子代理：父会话在等子代理时 openStep 一直开着 ⇒ **父场景标签照样亮** —— 正是用户要的"派出去也要有光效"。
//   子代理（2026-09-29 补齐）：父会话自己的记录里 `subagentCatalog.val.head.values[].childId` 就是它派出去的子会话 id
//     （引擎侧真身是会话 header 的 `parentSession`，但会话文件是 zstd 压缩的读不了；这个投影是明文，可直接读）
//     ⇒ 顺着它递归查子孙会话的在跑状态（最多两层）⇒ **父回合已结束、子代理还在跑时，父场景标签也亮** ✓
// 标签定位：#scenario-tabs .tab[data-sc-id="<场景id>"]；场景→面板 sessionId 用 app.listScenarios/getScenario 取，
//   60 秒刷一次映射（面板换了会话也能自动跟上）。
// ⚠ 幂等：⟳ 是热更新（本文件会被重新加载、DOM 不重载）⇒ 状态与计时器挂在 window.__dshSceneGlow 上，
//   每次重载只把 S.tick 指到新函数，**永远只有一个计时器**。
var GLOW_TICK_MS = 2500;
// 引擎用户数据目录（DSH_HOME）：**空 = 运行时从 app.getVersion().engineDir 推**（换电脑/换盘符都不用改这行），
// 老宿主没有 app:version 或它没带 engineDir 时退回下面这个兜底值。2026-10-12 为"拷给别人/换机开箱即用"改。
var GLOW_HOME = window.__dshGlowHome || '';
var GLOW_HOME_FALLBACK = '<工作台>\\引擎数据\\.dsh';
async function glowHome() {
  if (GLOW_HOME) return GLOW_HOME;
  try {
    var v = (window.app && window.app.getVersion) ? await window.app.getVersion() : null;
    if (v && v.engineDir) { GLOW_HOME = v.engineDir + '\\.dsh'; return GLOW_HOME; }
  } catch (e) { wbWarn(e) }
  return GLOW_HOME_FALLBACK;
}
var GLOW_READ_WINDOW_S = 900;   // 状态文件 15 分钟没动过的会话连读都不读（一步不可能开 15 分钟）

function glowTabEl(sceneId) {
  var bar = document.getElementById('scenario-tabs');
  if (!bar) return null;
  return bar.querySelector('.tab[data-sc-id="' + sceneId + '"]');
}
async function glowMapRefresh(S) {
  if (Date.now() - (S.mapAt || 0) < 60000 && Object.keys(S.sidByScene || {}).length) return;
  if (!(window.app && window.app.listScenarios && window.app.getScenario)) return;
  var list = [];
  try { list = (await window.app.listScenarios()) || []; } catch (e) { return; }
  var map = {};
  for (var i = 0; i < list.length; i++) {
    var id = list[i] && list[i].id;
    if (!id) continue;
    try {
      var sc = await window.app.getScenario(id);
      map[id] = ((sc && sc.panels) || []).filter(function (p) { return p && p.sessionId; })
        .map(function (p) { return p.sessionId; });
    } catch (e) { wbWarn(e) }
  }
  if (Object.keys(map).length) { S.sidByScene = map; S.mapAt = Date.now(); }
}
// 读一条会话的状态文件 ⇒ {busy, kids}
//   busy：openStep 非空（有一步开着）/ pendingCalls 非空（工具在飞）；**只有文件够新时才认**
//   子代理兜底：它自己是子代理（rows.subagent.identity 有值）且状态文件 ≤20 秒前刚写过 ⇒ 也算在跑
//     （子代理两步之间的缝隙可能既没 openStep 也没 pendingCalls，纯靠上面两条会闪）
//   kids：父会话记录里 subagentCatalog.val.head.values[].childId = 它派出去的子会话 id
//     ⚠ 即使父会话文件已经"不新"也要采 catalog —— 子代理长时间在跑时父会话自己是不写盘的
async function glowReadState(sid, wantCatalog) {
  var out = { busy: false, kids: [] };
  if (!(window.app && window.app.file && window.app.file.stat)) return out;
  var p = (await glowHome()) + '\\storages\\session_projcache\\sessions\\' + sid + '.json';
  var ageS = Infinity;
  try {
    var st = await window.app.file.stat(p);
    if (!st || !st.exists) return out;
    ageS = Date.now() / 1000 - (Number(st.mtime) || 0);
  } catch (e) { return out; }
  if (ageS > GLOW_READ_WINDOW_S && !wantCatalog) return out;
  try {
    var res = await window.app.file.read(p);
    var txt = (typeof res === 'string') ? res : (res && (res.text || res.data || res.content || res.body));
    if (!txt) return out;
    var rows = JSON.parse(txt).record.rows;
    var ss = rows && rows.sessionStats && rows.sessionStats.val;
    var isChild = !!(rows && rows.subagent && rows.subagent.val && rows.subagent.val.identity);
    if (ageS <= GLOW_READ_WINDOW_S && ss) {
      out.busy = !!(ss.openStep || (ss.pendingCalls && Object.keys(ss.pendingCalls).length));
      if (!out.busy && isChild && ageS <= 20) out.busy = true;
    }
    var cat = wantCatalog && rows && rows.subagentCatalog && rows.subagentCatalog.val;
    var vals = cat && cat.head && cat.head.values;
    if (Array.isArray(vals)) out.kids = vals.map(function (v) { return v && v.childId; }).filter(Boolean);
  } catch (e) { wbWarn(e) }
  return out;
}
// 场景在跑 = 它自己的会话在跑 **或** 它派出去的子孙会话在跑（子代理干活时父场景标签也亮）
async function glowTick() {
  var S = window.__dshSceneGlow;
  if (!S) return;
  await glowMapRefresh(S);
  if (!S.kids) S.kids = {};
  // 每 60 秒重采一次"父会话 → 子会话"清单（顺带把子会话的子会话也收进来，最多两层）
  if (!S.watch || Date.now() - (S.watchAt || 0) > 60000) {
    var watch = [];
    Object.keys(S.sidByScene || {}).forEach(function (sc) { watch = watch.concat(S.sidByScene[sc] || []); });
    for (var pass = 0; pass < 2; pass++) {
      for (var w = 0; w < watch.length; w++) {
        var st = await glowReadState(watch[w], true);
        if (st.kids.length) {
          S.kids[watch[w]] = st.kids;
          st.kids.forEach(function (k) { if (watch.indexOf(k) < 0) watch.push(k); });
        }
      }
    }
    S.watch = watch; S.watchAt = Date.now();
  }
  var cache = {};
  async function busyOf(sid, seen) {
    if (sid in cache) return cache[sid];
    if (seen[sid]) return false;
    seen[sid] = 1;
    var st = await glowReadState(sid, false), busy = st.busy;
    var kids = S.kids[sid] || [];
    for (var i = 0; i < kids.length && !busy; i++) busy = await busyOf(kids[i], seen);
    cache[sid] = busy;
    return busy;
  }
  var ids = Object.keys(S.sidByScene || {});
  for (var n = 0; n < ids.length; n++) {
    var sids = S.sidByScene[ids[n]] || [], busy = false;
    for (var k = 0; k < sids.length && !busy; k++) busy = await busyOf(sids[k], {});
    var tab = glowTabEl(ids[n]);
    if (!tab) continue;                                    // 标签还没建出来 / 独立窗口里没有它
    if (busy === tab.classList.contains('tab-working')) continue;
    tab.classList.toggle('tab-working', busy);             // 只有状态变了才写 DOM，平时零开销
  }
}
// 幂等启动：状态与计时器挂 window.__dshSceneGlow ⇒ ⟳ 热更新后旧计时器跑的是新代码，永远只有一个计时器
function ensureSceneGlow() {
  var S = window.__dshSceneGlow = window.__dshSceneGlow || { sidByScene: {}, mapAt: 0 };
  S.tick = glowTick;
  if (!S.timer) {
    S.timer = setInterval(function () {
      try { (window.__dshSceneGlow && window.__dshSceneGlow.tick ? window.__dshSceneGlow.tick : function () {})(); }
      catch (e) { wbWarn(e) }
    }, GLOW_TICK_MS);
  }
  try { S.tick(); } catch (e) { wbWarn(e) }
}

function autoInitScenarioTabBar() {
  var nav = document.getElementById('scenario-tabs');
  if (!nav || !nav.querySelector('.tab')) return false;
  if (nav.getAttribute('data-tabbar') === TABBAR_VERSION) return true;   // 已装过（外壳那次也会命中这里）
  tabListOf(nav).forEach(function (t) { t.draggable = false; t.removeAttribute('draggable'); });
  var persist = function (ids) {
    try {
      if (window.app && window.app.setSceneOrder) window.app.setSceneOrder(ids);     // 新外壳：主进程是权威
      else localStorage.setItem('scenarioTabOrder', JSON.stringify(ids));            // 老外壳：老 key，重启能被读走
    } catch (e) { wbWarn(e) }
  };
  Promise.resolve(window.app && window.app.listScenarios ? window.app.listScenarios() : [])
    .then(function (list) {
      // 固定组（"first": true）从场景表里现取，跟外壳那次用同一份数据 ⇒ 规则一致
      var pinned = (list || []).filter(function (s) { return s && s.first; })
        .map(function (s) { return s.id; });
      initScenarioTabBar({ nav: nav, persist: persist, pinnedIds: pinned });
    })
    .catch(function () { initScenarioTabBar({ nav: nav, persist: persist, pinnedIds: [] }); });
  return true;
}
// 轮询只在"还没装上"时活着，装上就停；用 window 旗标防止 ⟳ 反复重载攒出多个定时器
function ensureScenarioTabBar() {
  if (autoInitScenarioTabBar()) return;
  if (window.__kunTabBarRetry) return;
  var tries = 0;
  window.__kunTabBarRetry = setInterval(function () {
    if (autoInitScenarioTabBar() || ++tries > 40) {   // 最多 ~12 秒，够外壳把标签建出来
      clearInterval(window.__kunTabBarRetry);
      window.__kunTabBarRetry = null;
    }
  }, 300);
}
function decorateShell() {
  // 标签栏放**最前**：上面这些装饰函数任何一个抛错都会截断本函数，而标签栏交互不能因此装不上。
  try { ensureScenarioTabBar(); } catch (e) { wbWarn(e) }
  try { ensureSceneGlow(); } catch (e) { wbWarn(e) }
  decorateBrand();
  decorateToolbarIcons();
  decorateScenarioIcons();
  decorateWebAi();          // 顶栏五个网页版 AI 图标 + 预热（⟳ 重跑幂等）
  moveSceneToggleToTopbar();
  hideMovedTopbarButtons(); // 2026-10-24：序号 / 外观 / 远程控制 已收进 ⋯ ⇒ 顶栏这三个按钮藏起来
  widenMainHarnessView();
}
// 脚本在 </body> 前加载 → DOM 已就绪；万一以后挪进 head，这里也能补上
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', decorateShell, { once: true });
} else {
  decorateShell();
}


// 场景分离窗口（主进程 loadFile 时带 ?solo=1&scene=<id>）里的引擎界面分区。
// ⚠ 2026-09-19 三次定稿：AI 面板**不再**共用这个分区了，一律走 panelPartition（见下）。
// 这个函数现在只服务"没带 sessionId 的面板"：主窗口退回 persist:harness，
// 分离窗口必须"一窗一分区"（否则两个窗口互相改写 localStorage['dsh.sessions.current']，
// 引擎用它记住"上次会话"，会把对方带到别的会话去）。
function soloHarnessPartition() {
  try {
    var q = new URLSearchParams(location.search);
    if (!q.get('solo')) return 'persist:harness';
    var sid = String(q.get('scene') || 'x').replace(/[^a-zA-Z0-9_-]/g, '');
    return 'persist:harness-solo-' + (sid || 'x');
  } catch (e) { return 'persist:harness'; }
}

// ★每个 AI 面板用哪个分区★ 2026-09-19 三次定稿（这一次是探针实测定的，别再往回合）：
// 引擎事实：面板显示哪个会话，取决于应用启动时从 localStorage['dsh.sessions.current'] 恢复的那一个
// （packages/api/session-controller/src/client/sessions/service.ts 的 persist 名），
// 而**一个分区里只有这一个键**——它不区分标签、不区分面板。
//   结论一：两个面板**共用**一个分区 ⇒ 那个键只能表示"最后动过的那个面板" ⇒ 谁也没法被稳定钉住
//     （用户实感：「切过来是别的会话」「左右两个窗口都变成同一个会话」）。
//   结论二（2026-09-19 探针实测，**推翻**旧结论）：全新分区里"写好这个键 + reload"是**能直接进会话的**——
//     隐藏 Electron + 真引擎实测（<盘根>:\DSH\工具\probe-seed\）：写入目标 sessionId 后 reload，
//     1.4 秒后 document.title 就变成目标会话、正文 231 → 23031 字符、不再停欢迎页。
//     旧注释里"新分区只能停在欢迎页"是**看太早**造成的误判（那次快照在 reload 后 1 秒内就下了结论）。
//   ✓ 所以最终方案：**一板一分区**（panelPartition）＋ 每个面板往**自己的**键里写目标 id、reload 一次。
//     分区私有 ⇒ 两边写的是两个不同的 localStorage ⇒ 互抢/互刷在结构上不可能（"每隔一会跳一下刷新"不会再有）。
//   ✓ 代价：每个面板**第一次**打开会先闪一下欢迎页（约 1–2 秒）再 reload 到位；之后键里已经是目标 ⇒ 直接进、不再 reload。
function panelPartition(meta) {
  try {
    var solo = false, sid = '';
    try {
      var q = new URLSearchParams(location.search);
      solo = !!q.get('solo');
      sid = String(q.get('scene') || '').replace(/[^a-zA-Z0-9_-]/g, '');
    } catch (e) { solo = false; sid = ''; }
    var key = String((meta && meta.id) || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (meta && meta.sessionId && key) {
      // ① 带 sessionId（scenarios/*.json 里所有 AI 面板都必须带，见 scripts\sessions.mjs --check）：
      //    一板一分区；分离窗口再带上场景名，避免"同场景开两个窗口"时两个窗口共用一个分区。
      // 2026-11-12（P0：两块 AI 面板显示同一条会话）：分区名带上**绑定的 sessionId 后 8 位** ——
      //   即便面板 id 撞了/为空，也保证「一个面板一个分区」；换绑会话时分区随之换新，不会沿用旧面板状态。
      const sid8 = String(meta.sessionId).replace(/[^a-zA-Z0-9]/g, '').slice(-8);
      return (solo ? ('persist:harness-solo-' + (sid || 'x') + '-') : 'persist:harness-panel-') + key + '-' + sid8;
    }
    // ② 没带 sessionId：主窗口共用 persist:harness；分离窗口退回一窗一分区。
    return soloHarnessPartition();
  } catch (e) { return 'persist:harness'; }
}

// ============ harness：直接内嵌 DSH 引擎 对话窗口（带 sessionId 的面板一板一分区，见 panelPartition） ============
// ==================== 盘中雷达（radar 面板 · 2026-10-13 建）====================
// 定位：场景内的独立盯盘程序（不占 选股建议 的页签、不调用 AI、不消耗 token）。
// 数据：持仓 1.5s（腾讯行情 IPC）· 全市场榜单 3s（东财 clist IPC）· 板块 4s（Python 直连东财，走 stock:script:run）
// 命中即：面板内大卡片 + 提示音 + Windows 系统通知 + 事件流留痕。
// 规则沿用记忆表 kind=alert_rules（与「选股建议 · 🔔 提示」同一份 ⇒ AI 改一处两边都生效）。
// ---- 统一兜底取数（2026-10-14）------------------------------------------------
// 背景：东财 push2 的 clist（多股列表）接口在本机会被整段丢弃（RemoteDisconnected，
// 换镜像号 / 加 ut / 换协议都无效），而工作台的榜单 / 板块 / 机会票全依赖它
// ⇒ 三个扫描页签集体退回本地缓存、雷达"板块 0 个"。统一改走 scripts\mkt-fallback.py：
// 东财优先、失败自动降级到新浪 / 腾讯，并把真实来源(src)带回来给界面标注；
// 东财失败后脚本自身熔断 5 分钟（state 文件），不再每次白等 1.5 秒。
var MK_FALLBACK = '<工作台>\\外壳\\scripts\\mkt-fallback.py';
// 场景专属数据仓库（2026-10-14 建）：榜单/机会池/板块落库 + 基本面采集 + 调研报告
// 与 OA 场景的 data\oa.db 同一套"场景专属库"约定；CLI 与 mkt-fallback.py 同构，故共用这个 runner。
var MK_WH = '<工作台>\\外壳\\scripts\\warehouse.py';   // ★2026-10-15 从 data\stock\ 搬进 scripts\（进得了 backup 快照）
// ---- 买不了的板（2026-10-14 用户要求）：创业板 300/301、科创板 688/689 ----
// 这些票**只当板块参考**：不进机会池、不进机会事件、不弹窗，也不进「波段启动 / 超跌反弹」候选清单。
// （行情榜单快照照旧全收，方便复盘和看板块；情绪/涨停池是全市场口径，也不受影响。）
// 2026-10-14 追加：**北交所 43/83/87/88/920** 一并屏蔽 —— 权限门槛 50 万（创业板 10 万），
// 用户总资产 2.35 万，这三类都开不了；北交所还是 30% 涨跌幅 + ST 妖股扎堆，留着只会误导。
// 若哪天开了权限，从这里删掉对应前缀即可，**记得同步仓库侧 warehouse.py 的 NOBUY**。
var MK_NOBUY = ['300', '301', '688', '689', '43', '83', '87', '88', '920'];
var noBuy = function (code) {
  var c = String(code == null ? '' : code).replace(/^(sh|sz|bj)/i, '');
  return MK_NOBUY.some(function (p) { return c.indexOf(p) === 0; });
};
// 2026-10-14 显示用（用户："这个机会提示要显示票号，不然不好搜"）：
// 票号一律显示成 6 位纯数字（去掉 sh/sz/bj 前缀与 .SH/.SZ/.BJ 后缀），方便直接复制去行情软件搜。
// ⚠ 只用于"显示"：别拿它替换匹配/联动用的 keyOf（那边的语义保持原样，免得动到规则匹配）。
var mkC6 = function (code) {
  return String(code == null ? '' : code).replace(/^(sh|sz|bj)/i, '').replace(/\.(SH|SZ|BJ)$/i, '');
};
// 机会池分档（2026-10-14 从 makeRadar 提到顶层：雷达页签与「🚀 机会池」页签必须同一口径，
// 两处各写一份迟早跑偏）。A=涨停/触板 B=急拉≥5% C=温和2~5% D=微涨0~2%
var mkTierOf = function (x) {
  var pct = Number(x && x.pct), lp = Number(x && x.limitPct);
  if (x && (x.atLimit || (isFinite(lp) && lp > 0 && pct >= lp - 0.6))) return 'A';
  if (pct >= 5) return 'B';
  if (pct >= 2) return 'C';
  return 'D';
};
var TIER_MINI = { A: '涨停/触板', B: '急拉≥5%', C: '温和2~5%', D: '微涨0~2%' };

// ============ 机会票打分（2026-10-14 用户要求：给票打分 · 分析要具体 · 不能全是"打板"）============
// 为什么需要它：口径改成"拉涨即机会"之后，池里常年 60~110 只 —— A 档已封死的板和微涨 0.2% 的票
// 混在一起，光按涨幅排等于把"根本买不到"的推到最前面（用户原话"全是机会总不能全部都打板"）。
// 所以分数**不是"推荐买入"**，而是把票按「能不能参与、以什么方式参与」排队，并且每条都给出
// 可核对的理由（全部来自本地榜单字段，不联网、不耗 token）：
//   动能 0~30（涨幅/是否已封板）+ 量价 0~25（换手健康区）+ 市值 0~15
//   + 共振 0~15（池内同字号链条 + 领涨板块名粗匹配）+ 早板 0~10 − 风险扣分 0~40
// 真正有用的是 **act 动作**：已封板（打板买不到 → 看次日溢价）/ 冲板中 / 追涨 / 低吸 / 观察 / 回避。
// ⚠ 分数是本地规则的相对排序，不构成投资建议；理由是"数据长这样"，不是"该不该买"。
var MK_ACT = {
  seal:  { t: '已封板', o: 1, d: '已封死在涨停 ⇒ 打板买不到，只能看次日溢价（或炸板回封）' },
  board: { t: '冲板中', o: 2, d: '贴近涨停但未封 ⇒ 只能追板/排板，破板即走（高风险）' },
  chase: { t: '追涨',   o: 3, d: '急拉 5%~9.5% ⇒ 右侧追，别接在长上影上' },
  dip:   { t: '低吸',   o: 4, d: '温和 2%~5% 且换手健康 ⇒ 等回踩，不追高' },
  watch: { t: '观察',   o: 5, d: '涨幅小 / 缩量 / 回落 ⇒ 只进池记录，暂不参与' },
  avoid: { t: '回避',   o: 6, d: '有硬风险（ST / 爆量 / 深回落 / 高位连板）⇒ 不碰' }
};
var MK_F2 = function (v, d) { var n = Number(v); return isFinite(n) ? n.toFixed(d == null ? 2 : d) : '--'; };
var mkHM = function (ts) {
  var d = new Date(ts), p = function (n) { return n < 10 ? '0' + n : '' + n; };
  return p(d.getHours()) + ':' + p(d.getMinutes());
};
var mkStName = function (name) { return /ST|退/.test(String(name || '')); };
// 领涨板块名与股票名**粗匹配**（没有成分股映射，只能按名称窗口匹配；4 字窗口优先，减少"XX科技"式误配）
var mkOppBoardHit = function (name, boards) {
  var n = String(name || '');
  if (n.length < 2 || !boards || !boards.length) return '';
  for (var i = 0; i < boards.length && i < 24; i++) {
    var b = boards[i];
    if (!b || !b.n || !(Number(b.p) > 1)) continue;
    var bn = String(b.n);
    for (var L = 4; L >= 2; L--) {
      for (var j = 0; j + L <= bn.length; j++) {
        if (n.indexOf(bn.substr(j, L)) >= 0) return bn + ' +' + MK_F2(b.p) + '%（名称粗匹配）';
      }
    }
  }
  return '';
};
var mkOppScore = function (x, ctx) {
  ctx = ctx || {};
  var why = [], risk = [];
  var pct = Number(x.pct) || 0, turn = Number(x.turn) || 0;
  var yi = (Number(x.mcap) || 0) / 1e8;
  var atLimit = !!x.atLimit, st = mkStName(x.name);
  var hist = (x.hist && x.hist.length ? x.hist : [pct]);
  var hi = Math.max.apply(null, hist);
  var lbc = (ctx.zt && ctx.zt[x.code]) || 0;
  var s = 0;
  // ① 动能 0~30
  if (atLimit) { s += 30; why.push('已封板'); }
  else if (pct >= 9.5) { s += 28; why.push('贴近涨停 ' + MK_F2(pct) + '%'); }
  else if (pct >= 7) { s += 24; why.push('大涨 ' + MK_F2(pct) + '%'); }
  else if (pct >= 5) { s += 21; why.push('急拉 ' + MK_F2(pct) + '%'); }
  else if (pct >= 3) { s += 15; why.push('中阳 ' + MK_F2(pct) + '%'); }
  else if (pct >= 2) { s += 12; why.push('温和 ' + MK_F2(pct) + '%'); }
  else { s += 6; why.push('微涨 ' + MK_F2(pct) + '%'); }
  // ② 量价：换手健康区 0~25（<1% 无量、3~15% 接力健康、>25% 多半派发）
  if (turn >= 3 && turn <= 15) { s += 25; why.push('换手 ' + MK_F2(turn) + '% 健康'); }
  else if (turn > 15 && turn <= 25) { s += 16; why.push('换手 ' + MK_F2(turn) + '% 偏大'); }
  else if (turn >= 1 && turn < 3) { s += 13; why.push('换手 ' + MK_F2(turn) + '% 偏轻'); }
  else if (turn > 25) { s += 4; risk.push('换手 ' + MK_F2(turn) + '% 过大（派发/接盘）'); }
  else { s += 7; risk.push('换手 ' + MK_F2(turn) + '% 极低（无量，跟不动）'); }
  // ③ 市值适配 0~15（本账户 2.35 万：20~200 亿兼顾弹性与流动性）
  if (yi >= 20 && yi <= 200) { s += 15; }
  else if (yi > 200 && yi <= 500) { s += 10; }
  else if (yi > 500) { s += 4; risk.push('市值 ' + MK_F2(yi, 0) + ' 亿偏大（弹性弱）'); }
  else if (yi > 0) { s += 7; risk.push('市值 ' + MK_F2(yi, 0) + ' 亿偏小（易被操纵）'); }
  else { s += 8; }
  // ④ 共振 0~15：池内"同字号"链条（≥3 只同前两字 = 一条题材链）+ 领涨板块名粗匹配
  var chain = (ctx.chains && ctx.chains[String(x.name || '').slice(0, 2)]) || 0;
  if (chain >= 3) { s += 8; why.push('同字号 ' + String(x.name).slice(0, 2) + ' × ' + chain + ' 只（题材链）'); }
  var bd = mkOppBoardHit(x.name, ctx.boards);
  if (bd) { s += 7; why.push('疑似 ' + bd); }
  if (!chain && !bd) s += 4;
  // ⑤ 早板 0~10：A 档 + 首见早（09:50 前就进池）⇒ 资金提前做，次日溢价概率高
  var early = false;
  if (atLimit && x.first) {
    var d0 = new Date(x.first);
    early = (d0.getHours() * 60 + d0.getMinutes()) <= (9 * 60 + 50);
  }
  if (early) { s += 10; why.push('早板 ' + mkHM(x.first)); }
  else if (atLimit) s += 5;
  // ⑥ 风险扣分
  if (st) { s -= 25; risk.push('ST/退市风险股'); }
  if (lbc >= 3) { s -= 12; risk.push('已 ' + lbc + ' 连板（高位）'); }
  else if (lbc === 2) { s -= 4; risk.push('2 连板'); }
  if (hi - pct >= 4) { s -= 12; risk.push('冲高回落（曾 +' + MK_F2(hi) + '% → 现 +' + MK_F2(pct) + '%）'); }
  else if (hist.length >= 4 && hist[hist.length - 1] < hist[hist.length - 3]) { s -= 4; risk.push('连续两轮走弱'); }
  s = Math.max(0, Math.min(100, Math.round(s)));
  // ⑦ 动作：先看硬风险与位置，再看涨幅 —— 这就是"不是所有机会都能打板"的落点
  var act;
  if (st) act = 'avoid';
  else if (risk.length >= 2) act = 'avoid';
  else if (atLimit) act = 'seal';
  else if (pct >= 9.5) act = 'board';
  else if (pct >= 5) act = 'chase';
  else if (pct >= 2 && turn >= 2) act = 'dip';
  else act = 'watch';
  if ((act === 'chase' || act === 'dip') && (turn > 25 || hi - pct >= 4)) act = 'watch';
  // ⑧ 一句话结论（具体到数字，便于核对）
  var say;
  if (act === 'seal') say = '打板买不到 ⇒ 看次日溢价' + (early ? '（' + mkHM(x.first) + ' 早板，越早越强）' : '') + ' · 换手 ' + MK_F2(turn) + '%';
  else if (act === 'board') say = '未封板，只能追板/排板 ⇒ 破板即走 · 现 +' + MK_F2(pct) + '% 换手 ' + MK_F2(turn) + '%';
  else if (act === 'chase') say = '右侧追涨（+' + MK_F2(pct) + '% 换手 ' + MK_F2(turn) + '%）⇒ 回踩不破均价线再看';
  else if (act === 'dip') say = '低吸（+' + MK_F2(pct) + '% 换手 ' + MK_F2(turn) + '%）⇒ 等回踩，别追高';
  else if (act === 'avoid') say = '回避：' + (risk.join(' · ') || '风险项过多');
  else say = '只是进池（+' + MK_F2(pct) + '% 换手 ' + MK_F2(turn) + '%）⇒ 观察，不动手';
  return { s: s, act: act, why: why, risk: risk, say: say, early: early, lbc: lbc };
};
// 批量打分（算"同字号链条"要全池口径）→ 按分数降序返回 [{x, r}]
var mkOppScoreAll = function (arr, ctx) {
  ctx = ctx || {};
  var chains = {};
  arr.forEach(function (x) {
    var k = String(x.name || '').slice(0, 2);
    if (k.length === 2) chains[k] = (chains[k] || 0) + 1;
  });
  ctx.chains = chains;
  return arr.map(function (x) { return { x: x, r: mkOppScore(x, ctx) }; })
    .sort(function (a, b) { return b.r.s - a.r.s || Number(b.x.pct) - Number(a.x.pct); });
};
// 雷达 → 情绪页签左栏的数据桥（makeRadar 与 makeScreen 是两套闭包，只能这样递）
var MK_OPP_SNAP = { pool: {}, boards: [], ts: 0 };
var MK_ZT_SNAP = {};        // 涨停池：代码 -> 连板数（情绪页签扫描时刷新）
// 最近一次取数失败的原因（排障用：面板上会亮出来，不再只有一句"失败"）
var MK_LAST = { args: null, err: '', out: '' };
var mkPyRun = async (args, scriptPath) => {
  try {
    const f = scriptPath || MK_FALLBACK;
    const py = 'import sys\n' +
      'sys.argv = ["fb"] + ' + JSON.stringify(args) + '\n' +
      'exec(compile(open(r"' + f + '", encoding="utf-8").read(), "fb", "exec"), {"__name__": "__main__"})';
    const r = await window.app.stock.script.run(py);
    if (!r || !r.ok) {
      MK_LAST.args = args;
      MK_LAST.err = String((r && r.err) || '无返回').slice(-200);
      MK_LAST.out = String((r && r.out) || '').slice(-200);
      return null;
    }
    const line = String(r.out || '').trim().split('\n').filter(Boolean).pop() || '';
    try { return JSON.parse(line); } catch (e2) {
      MK_LAST.args = args; MK_LAST.err = 'JSON 解析失败'; MK_LAST.out = line.slice(-200);
      return null;
    }
  } catch (e) {
    MK_LAST.args = args; MK_LAST.err = String((e && e.message) || e).slice(-200);
    return null;
  }
};

var makeRadar = (host) => {
  var K = window.app.stock;
  var disposed = false;
  var timers = [];
  var CFG_KEY = 'radar_cfg_v1';
  var cf = { sound: true, notify: true, paused: false };
  try { var saved = JSON.parse(localStorage.getItem(CFG_KEY) || '{}'); if (saved && typeof saved === 'object') { cf.sound = saved.sound !== false; cf.notify = saved.notify !== false; } } catch (e) { wbWarn(e) }
  var rules = [];                       // 持仓规则（记忆表来的）
  var rulesId = null;
  var quotes = {};                      // 归一化代码 -> 行情
  var prevPx = {};                      // 代码 -> 上一轮价格（急动检测）
  var evs = [];                         // 事件流（新在前）
  var boards = [];                      // 最新板块快照
  var bHist = {};                       // 板块代码 -> [{p,ts}...]
  var cd = {};                          // 冷却：key -> ts
  var rankPrev = 0;                     // 上一轮涨停只数
  // ---- 机会池（2026-10-14 用户口径：**只要在拉涨（pct>0）就全部算机会**）----
  // 判定上不设任何门槛（市值/换手/涨幅区间都不拦，旧口径"涨 8% 的强势票反被丢掉"已废）；
  // 只按强度分 A/B/C/D 四档，**弹窗只推 A、B 两档**，C/D 进池计数不刷屏。
  var oppPool = {};                     // 代码 -> {code,name,pct,price,turn,mcap,tier,ts,first,hit}
  var oppTier = { A: 0, B: 0, C: 0, D: 0 };
  var whSt = { ts: 0, n: 0, err: '' };  // 仓库落库状态（data\stock\warehouse.db）
  var TIER_NAME = TIER_MINI;          // 顶层一份（「🚀 机会池」页签共用）
  var tierOf = mkTierOf;              // 分档口径在顶层（「🚀 机会池」页签共用同一份，别再各写一份）
  var rdState = {};                     // 规则上升沿
  var judging = true;                   // 是否允许"判定/报警"（休市快照那一次取数置 false，见 tickFast）
  // ★2026-10-15：`cd`（冷却）与 `rdState`（上升沿）原来是**纯内存** ⇒ 刷新面板 / 切回场景后，
  //   条件仍成立的持仓规则会**再响一次铃**、已经推过的机会票也会再弹一遍（提示引擎的 alertState 早就持久化了）。
  //   现在一起存 localStorage；冷却表只留 12 小时内的，免得越积越多。
  var RD_STATE_KEY = 'radar_state_v1';
  var saveRdState = function () {
    try {
      var cut = Date.now() - 12 * 3600e3, keep = {};
      Object.keys(cd).forEach(function (k) { if (cd[k] > cut) keep[k] = cd[k]; });
      cd = keep;
      localStorage.setItem(RD_STATE_KEY, JSON.stringify({ rd: rdState, cd: cd }));
    } catch (e) { wbWarn(e) }
  };
  try {
    var _rd = JSON.parse(localStorage.getItem(RD_STATE_KEY) || '{}');
    if (_rd && typeof _rd === 'object') {
      if (_rd.rd && typeof _rd.rd === 'object') rdState = _rd.rd;
      if (_rd.cd && typeof _rd.cd === 'object') cd = _rd.cd;
    }
  } catch (e) { wbWarn(e) }
  var flash = null, err = '', at = 0, busy = { hold: false, rank: false, board: false };
  var nEv = 0;
  var DEFAULTS = [
    { code: '002866', name: '传艺科技', t: 'p', op: 'gte', v: 17.38, tag: '持仓', note: '传艺 200 股：到 MA5 17.38 ⇒ 先减 100', on: true },
    { code: '002866', name: '传艺科技', t: 'p', op: 'gte', v: 18.60, tag: '持仓', note: '传艺 200 股：前高密集 18.32~18.59 ⇒ 剩 100 全清', on: true },
    { code: '002866', name: '传艺科技', t: 'p', op: 'lte', v: 15.50, tag: '持仓', note: '★传艺：破 MA20 15.505 + 成本 15.533 ⇒ 全清', on: true },
    { code: '605258', name: '协和电子', t: 'p', op: 'gte', v: 43.92, tag: '持仓', note: '协和 300 股：到 10-15 高 43.92 ⇒ 减 150', on: true },
    { code: '605258', name: '协和电子', t: 'p', op: 'gte', v: 45.77, tag: '持仓', note: '★协和：到前高 45.77 ⇒ 剩 150 全清', on: true },
    { code: '605258', name: '协和电子', t: 'p', op: 'lte', v: 39.85, tag: '持仓', note: '协和：破 MA5 39.85／MA10 40.25 ⇒ 减 150', on: true },
    { code: '605258', name: '协和电子', t: 'p', op: 'lte', v: 38.90, tag: '持仓', note: '★协和：破 MA20 38.913 ⇒ 全清', on: true },
    { code: '002498', name: '汉缆股份', t: 'p', op: 'gte', v: 6.11, tag: '持仓', note: '汉缆 1200 股：到 MA5 6.108／MA10 6.123 ⇒ 减 600', on: true },
    { code: '002498', name: '汉缆股份', t: 'p', op: 'gte', v: 6.37, tag: '持仓', note: '汉缆：到 MA20 6.372 ⇒ 再减 600 清光', on: true },
    { code: '002498', name: '汉缆股份', t: 'p', op: 'lte', v: 5.60, tag: '持仓', note: '★汉缆：破 10-15 低 5.64（20 日最低）⇒ 全清止损', on: true }
  ];
  var KW = ['电子', '光电', '半导', '芯片', '通信', '算力', '液冷', '铜箔', '玻纤', '存储', '军工', '稀土', '航运', '机器人', '固态', '储能', '光模块', '数据中心', '印制电路'];
  var f2 = function (v, d) { var n = Number(v); return isFinite(n) ? n.toFixed(d == null ? 2 : d) : '--'; };
  var pad = function (n) { return n < 10 ? '0' + n : '' + n; };
  var hhmm = function (ts) { var d = new Date(ts); return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); };
  var keyOf = function (code) { return String(code || '').replace(/\.(SH|SZ|BJ)$/i, ''); };
  // 6 位纯代码 → 腾讯/新浪要的带市场前缀代码（sh/sz/bj）。2026-10-15 加：
  //   兜底脚本 `--quotes` 只认带前缀的（实测不认 6 位裸代码）⇒ 两处口径必须分开：
  //   `keyOf` 是**内部匹配键**（保持裸代码），`tkOf` 只用于**对外请求**。
  var tkOf = function (code) {
    var c = keyOf(code);
    if (/^(60|68|9)/.test(c)) return 'sh' + c;
    if (/^(43|83|87|88|920)/.test(c)) return 'bj' + c;
    return 'sz' + c;
  };
  var qGet = function (code) {
    var c = keyOf(code);
    if (quotes[c]) return quotes[c];
    var pre = /^(60|68|9)/.test(c) ? 'sh' : 'sz';
    if (quotes[pre + c]) return quotes[pre + c];
    return null;
  };
  var cool = function (key, ms) { var t = Date.now(); if (cd[key] && t - cd[key] < ms) return false; cd[key] = t; return true; };
  var beep = function (kind) {
    if (!cf.sound) return;
    try {
      var AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
      var ctx = new AC(), o = ctx.createOscillator(), g = ctx.createGain();
      o.connect(g); g.connect(ctx.destination); o.type = 'sine';
      var hi = kind === 'opp';
      o.frequency.value = hi ? 740 : 430;
      g.gain.value = 0.07;
      o.start();
      o.frequency.linearRampToValueAtTime(hi ? 1180 : 300, ctx.currentTime + 0.16);
      g.gain.exponentialRampToValueAtTime(0.0008, ctx.currentTime + 0.34);
      o.stop(ctx.currentTime + 0.36);
      setTimeout(function () { try { ctx.close(); } catch (e) { wbWarn(e) } }, 900);
    } catch (e) { wbWarn(e) }
  };
  var ntfDiag = '';                     // 系统通知自检/发送结果：'' / 'ok' / 失败原因（显示在按钮上）
  var ntfPerm = function () {
    try { return (window.Notification && Notification.permission) || 'unsupported'; } catch (e) { return 'error'; }
  };
  var sysNotify = function (title, text, force) {
    if (!cf.notify && !force) return;
    try {
      if (!window.Notification) { ntfDiag = '本环境无 Notification'; return; }
      var fire = function () {
        try {
          // ⚠ 两个都写：renderer 侧只认标准的 requireInteraction，timeoutType 是 Electron 主进程侧的名字；
          //   目标一致 —— Windows 上横幅**不自动消失**（盯盘告警不能被 5 秒卷走）
          new Notification(title, { body: text, silent: false, requireInteraction: true, timeoutType: 'never' });
          ntfDiag = 'ok';
        } catch (e) { ntfDiag = '弹窗抛错'; }
      };
      if (Notification.permission === 'granted') fire();
      else if (Notification.permission !== 'denied') {
        Notification.requestPermission().then(function (p) { if (p === 'granted') fire(); else ntfDiag = '未授权(' + p + ')'; });
      } else ntfDiag = '未授权(denied)';
    } catch (e) { ntfDiag = '通知异常'; }
    try { paintTop(); } catch (e) { wbWarn(e) }
  };
  var bridge = null;                    // 合并页注入：把命中同步到页面顶部的置顶横幅
  // 2026-10-15：休市快照期间（judging=false）事件只丢弃、不落流、不响铃、不弹窗 —— 收盘价不该在晚上报"命中"。
  var push = function (ev) {
    if (!judging) return;
    ev.ts = Date.now();
    // 2026-10-14 用户要求「这个机会提示要显示票号，不然不好搜」：
    // 统一在事件入口补一次票号 ⇒ 弹窗横幅 / 事件流 / 系统通知 三处同源，不会各写各的漏掉某处
    if (ev.code) {
      var c6 = mkC6(ev.code);
      if (c6 && c6 !== '*' && String(ev.title || '').indexOf(c6) < 0) {
        var nm = String(ev.name || '');
        var tt = String(ev.title || '');
        ev.title = (nm && tt.indexOf(nm) === 0) ? tt.replace(nm, nm + ' ' + c6) : (tt ? tt + '　' + c6 : c6);
      }
    }
    evs.unshift(ev);
    if (evs.length > 80) evs.length = 80;
    nEv++;
    if (!ev.quiet) {
      flash = ev;
      beep(ev.kind);
      sysNotify((ev.kind === 'risk' ? '⚠ ' : ev.kind === 'opp' ? '🚀 ' : '🔔 ') + ev.tag + ' · ' + ev.title, ev.text);
      if (bridge) { try { bridge(ev); } catch (e) { wbWarn(e) } }
    }
    paintFlash(); paintEvents();
    saveRdState();   // ★2026-10-15：连冷却一起落盘，重载后不再重复弹已推过的票
  };
  // ---------------- 渲染 ----------------
  var root = el('div', 'rd-root');
  var top = el('div', 'rd-top');
  var holdBox = el('div', 'rd-holds');
  var oppTitle = el('div', 'rd-sec', '🚀 机会池（拉涨即进池 · 分档只收口弹窗）');
  var oppBox = el('div', 'rd-opps');
  var bdTitle = el('div', 'rd-sec', '🧭 板块异动（4 秒轮询 · 东财实时）');
  var bdBox = el('div', 'rd-boards');
  var evTitle = el('div', 'rd-sec', '📡 事件流（新在前，留 80 条）');
  var evBox = el('div', 'rd-events');
  // ★2026-10-15（用户要求「只留下一个提示卡片，省窗口」）：雷达块里原来还有一张和页面最顶
  //   「置顶横幅」(rd-alertbar) **完全同源**的大卡片 rd-flash（同一条命中画两遍，占 3~4 行）。
  //   现在只留置顶那张（sticky，永远第一眼看到），rd-flash 不再建、也不再进 DOM；
  //   `paintFlash()` 保留成空实现，调用点不用动。雷达的"就绪"提示本来就由置顶横幅负责。
  [top, holdBox, oppTitle, oppBox, bdTitle, bdBox, evTitle, evBox].forEach(function (x) { root.appendChild(x); });
  host.appendChild(root);
  var btnSound, btnNotify, btnPause;
  var mkBtn = function (txt, on, fn) {
    var b = el('button', 'rd-btn' + (on ? ' on' : ''), txt);
    b.addEventListener('click', fn);
    return b;
  };
  var paintOpp = function () {
    try {
      paintOppInner();
    } catch (e) { wbWarn(e) }
  };
  // 机会池排序：2026-10-14 起**默认按打分**（用户："给票打分；全是机会总不能全部都打板"），
  // 可以一键切回按涨幅（旧口径）。选择记在 localStorage。
  var oppSort = 'score';
  try { if (localStorage.getItem('radar_opp_sort') === 'pct') oppSort = 'pct'; } catch (e) { wbWarn(e) }
  var paintOppInner = function () {
    oppBox.innerHTML = '';
    var arr = Object.keys(oppPool).map(function (k) { return oppPool[k]; });
    if (!arr.length) { oppBox.appendChild(el('div', 'rd-empty', '机会池空：等涨幅榜刷新（休市时不增长）。')); return; }
    // 打分（全池口径算"同字号链条"）+ 发布快照给「🚀 机会池」页签 / 提示引擎
    var scored = mkOppScoreAll(arr, { boards: boards, zt: MK_ZT_SNAP });
    // ★2026-10-15：别覆盖 `pool`！那是「🚀 机会池」页签唯一的显示数据源（它自己每 8 秒写一次），
    //   雷达每 5 秒再写一遍 ⇒ 两边互相盖，页面上的"共 N 只"会在两个池子之间莫名跳动。
    //   雷达自己的池放在 `radarPool`（页面只读 pool；`boards` 两边共用，雷达这份更新，照旧写）。
    MK_OPP_SNAP.radarPool = oppPool; MK_OPP_SNAP.boards = boards; MK_OPP_SNAP.ts = Date.now();
    // 2026-10-14：以前这里派发 oppPoolUpdate 给「情绪」页签左栏；机会池已改成单开一页且**自己轮询**
    // （见 makeScreen 的 pollOppPage），所以没人再监听这个事件了。留着不碍事（万一以后有别的订阅者）。
    try { window.dispatchEvent(new CustomEvent('oppPoolUpdate')); } catch (e2) { wbWarn(e2) }
    var head = el('div', 'rd-opp-hd');
    // 档位数字按**池子构成**算（不是本轮扫描），免得 A+B ≠ 共 N 只让人以为漏了
    var cnt = { A: 0, B: 0, C: 0, D: 0 };
    arr.forEach(function (x) { if (cnt[x.tier] != null) cnt[x.tier]++; });
    ['A', 'B', 'C', 'D'].forEach(function (t) {
      head.appendChild(el('span', 'rd-opp-t rd-t' + t, t + ' ' + TIER_NAME[t] + ' ' + cnt[t]));
    });
    head.appendChild(el('span', 'rd-opp-t', '共 ' + arr.length + ' 只'));
    oppBox.appendChild(head);
    // 动作分布 —— 这才是"不能全部打板"的答案：每种参与方式各有多少只
    var acts = { seal: 0, board: 0, chase: 0, dip: 0, watch: 0, avoid: 0 };
    scored.forEach(function (z) { if (acts[z.r.act] != null) acts[z.r.act]++; });
    var hd2 = el('div', 'rd-act-hd');
    ['board', 'seal', 'chase', 'dip', 'watch', 'avoid'].forEach(function (k) {
      if (!acts[k]) return;
      var t = el('span', 'mk-act mk-act-' + k, MK_ACT[k].t + ' ' + acts[k]);
      t.title = MK_ACT[k].d;
      hd2.appendChild(t);
    });
    var sb = el('button', 'rd-btn rd-sort', oppSort === 'score' ? '排序：评分' : '排序：涨幅');
    sb.title = '切换排序：按打分（能不能参与 / 以什么方式参与）⇄ 按涨幅';
    sb.addEventListener('click', function () {
      oppSort = oppSort === 'score' ? 'pct' : 'score';
      try { localStorage.setItem('radar_opp_sort', oppSort); } catch (e2) { wbWarn(e2) }
      paintOpp();
    });
    hd2.appendChild(sb);
    oppBox.appendChild(hd2);
    var list = scored.slice();
    if (oppSort === 'pct') list.sort(function (a, b) { return Number(b.x.pct) - Number(a.x.pct); });
    var nShow = 15;
    list.slice(0, nShow).forEach(function (z) {
      var x = z.x, r = z.r;
      var row = el('div', 'rd-opp sel rd-opp2');
      var l1 = el('div', 'rd-opp-l1');
      l1.appendChild(el('span', 'rd-score ' + (r.s >= 80 ? 'hi' : r.s >= 65 ? 'mid' : r.s >= 50 ? 'lo' : 'bad'), String(r.s)));
      l1.appendChild(el('span', 'rd-opp-tag rd-t' + x.tier, x.tier));
      l1.appendChild(el('span', 'mk-act mk-act-' + r.act, MK_ACT[r.act].t));
      l1.appendChild(el('span', 'nm', (mkC6(x.code) + ' ' + (x.name || '')).trim()));
      l1.appendChild(el('span', 'rd-up', '+' + f2(x.pct) + '%'));
      row.appendChild(l1);
      row.appendChild(el('div', 'rd-why', r.say + (r.risk.length ? '　⚠ ' + r.risk.join(' · ') : '')));
      row.title = '点击看 K 线 ｜ ' + mkC6(x.code) + ' ' + (x.name || '') + ' ｜ 打分 ' + r.s + '/100（动能30+量价25+市值15+共振15+早板10−风险）' +
        '\n加分项：' + r.why.join(' · ') + (r.risk.length ? '\n风险项：' + r.risk.join(' · ') : '') +
        '\n本地规则排序，仅供参考，不是投资建议';
      row.addEventListener('click', function () {
        try { window.dispatchEvent(new CustomEvent('stockSelect', { detail: { code: keyOf(x.code), name: x.name || '' } })); } catch (e2) { wbWarn(e2) }
      });
      oppBox.appendChild(row);
    });
    if (arr.length > nShow) oppBox.appendChild(el('div', 'rd-empty', '（只列前 ' + nShow + ' 只 · 全池 ' + arr.length + ' 只已落库 data\\stock\\warehouse.db）'));
  };
  var paintTop = function () {
    top.innerHTML = '';
    var trading = isTradingNow();
    top.appendChild(el('span', 'rd-dot' + (trading ? ' on' : '')));
    top.appendChild(el('span', '', trading ? '盯盘中' : '休市'));
    top.appendChild(el('span', '', '最近检查 ' + (at ? hhmm(at) : '--')));
    top.appendChild(el('span', '', '持仓 ' + rules.filter(function (r) { return r.on !== false; }).length + ' 条规则'));
    top.appendChild(el('span', '', '板块 ' + boards.length + ' 个'));
    top.appendChild(el('span', '', '机会池 ' + Object.keys(oppPool).length + ' 只'));
    top.appendChild(el('span', '', '命中 ' + nEv));
    if (whSt.ts) top.appendChild(el('span', 'rd-src', '仓库落库 ' + hhmm(whSt.ts) + ' ×' + whSt.n));
    else if (whSt.err) top.appendChild(el('span', 'rd-err', '仓库 ' + String(whSt.err).slice(0, 70)));
    if (err) top.appendChild(el('span', 'rd-err', err));
    if (rankSrc || boardSrc || quoteSrc) {
      top.appendChild(el('span', 'rd-src', '数据源 ' + [rankSrc && '榜:' + rankSrc, boardSrc && '板块:' + boardSrc, quoteSrc && '行情:' + quoteSrc].filter(Boolean).join(' ')));
    }
    btnSound = mkBtn(cf.sound ? '🔊 提示音' : '🔇 静音', cf.sound, function () { cf.sound = !cf.sound; saveCfg(); paintTop(); });
    btnNotify = mkBtn(cf.notify ? ('🪟 系统通知' + (ntfDiag === 'ok' ? ' ✓' : ntfDiag ? ' ⚠' : '')) : '🪟 通知关', cf.notify, function () { cf.notify = !cf.notify; saveCfg(); if (cf.notify) sysNotify('盘中雷达 · 测试', '系统通知已开启：命中会弹到桌面横幅（没看到＝Windows 把横幅拦了）'); paintTop(); });
    btnNotify.title = '通知权限：' + ntfPerm() + (ntfDiag ? '　最近一次发送：' + ntfDiag : '') + '　—— 按钮上若显示 ⚠ 说明是系统侧没弹';
    btnPause = mkBtn(cf.paused ? '▶ 继续' : '⏸ 暂停', cf.paused, function () { cf.paused = !cf.paused; saveCfg(); paintTop(); });
    top.appendChild(btnSound); top.appendChild(btnNotify); top.appendChild(btnPause);
    top.appendChild(mkBtn('🗑 清空事件', false, function () { evs = []; nEv = 0; flash = null; paintFlash(); paintEvents(); paintTop(); }));
  };
  // 2026-10-15：这张面板内大卡片已下线（与置顶横幅同源、重复占高度）⇒ 空实现，调用点保留。
  //   命中信息的落点现在是：① 页面最顶的 sticky 置顶横幅（唯一那张"提示卡片"）
  //   ② 事件流的一行留痕 ③ 提示音/系统通知。
  var paintFlash = function () { return; };
  var paintHolds = function () {
    holdBox.innerHTML = '';
    var codes = [];
    rules.forEach(function (r) { var c = keyOf(r.code); if (c && c !== '*' && codes.indexOf(c) < 0) codes.push(c); });
    if (!codes.length) { holdBox.appendChild(el('div', 'rd-empty', '暂无持仓规则')); return; }
    codes.forEach(function (c) {
      var q = qGet(c);
      var nm = (rules.filter(function (r) { return keyOf(r.code) === c; })[0] || {}).name || c;
      // 2026-10-14 用户要求：左边持仓票也要能点开看（联动趋势看板，与机会池/事件流一致）
      var box = el('div', 'rd-hold sel');
      box.title = '点击看 ' + nm + ' 的 K 线（联动趋势看板）';
      box.addEventListener('click', function () {
        try { window.dispatchEvent(new CustomEvent('stockSelect', { detail: { code: c, name: nm } })); } catch (e) { wbWarn(e) }
      });
      box.appendChild(el('div', 'n', nm + ' ' + c));
      if (!q) { box.appendChild(el('div', 'p', '--')); holdBox.appendChild(box); return; }
      var up = Number(q.pct) >= 0;
      box.appendChild(el('div', 'p ' + (up ? 'rd-up' : 'rd-dn'), f2(q.price) + '  ' + (up ? '+' : '') + f2(q.pct) + '%'));
      var near = rules.filter(function (r) { return keyOf(r.code) === c && r.on !== false; }).map(function (r) { return (r.op === 'gte' ? '↑' : '↓') + f2(r.v); }).join(' ');
      box.appendChild(el('div', 's', '换手 ' + f2(q.turn) + '%　' + near));
      box.appendChild(el('div', 's', '量 ' + (q.amount ? f2(Number(q.amount) / 1e8, 2) + ' 亿' : '--')));
      holdBox.appendChild(box);
    });
  };
  var paintEvents = function () {
    evBox.innerHTML = '';
    if (!evs.length) { evBox.appendChild(el('div', 'rd-empty', '暂无事件。')); return; }
    evs.slice(0, 40).forEach(function (e) {
      var row = el('div', 'rd-ev' + (e.code ? ' sel' : ''));
      row.appendChild(el('span', 'tm', hhmm(e.ts).slice(0, 5)));
      row.appendChild(el('span', 'tag', e.tag));
      row.appendChild(el('span', 'tx', e.title + ' — ' + e.text));
      if (e.code) row.addEventListener('click', function () { try { window.dispatchEvent(new CustomEvent('stockSelect', { detail: { code: keyOf(e.code), name: e.name || '' } })); } catch (x) { wbWarn(x) } });
      evBox.appendChild(row);
    });
  };
  var paintBoards = function () {
    bdBox.innerHTML = '';
    var top10 = boards.slice().filter(function (b) { return Number(b.p) > 0.6; }).slice(0, 10);
    if (!top10.length) { bdBox.appendChild(el('div', 'rd-empty', err ? '板块数据暂不可用：' + err : '暂无明显走强板块。')); return; }
    top10.forEach(function (b) {
      var row = el('div', 'rd-bd');
      row.appendChild(el('span', 'nm', (b.kind === 'con' ? '【概】' : '') + b.n));
      row.appendChild(el('span', 'rd-up', '+' + f2(b.p) + '%'));
      row.appendChild(el('span', '', '主力 ' + f2(Number(b.m) / 1e8, 1) + ' 亿'));
      row.appendChild(el('span', '', '涨' + (b.u == null ? '-' : b.u) + '/跌' + (b.dn == null ? '-' : b.dn)));
      if (b.ld) row.appendChild(el('span', '', '领涨 ' + b.ld + ' ' + f2(b.lp) + '%'));
      bdBox.appendChild(row);
    });
  };
  // ---------------- 轮询 ----------------
  var isTradingNow = function () {
    var d = new Date(Date.now() + 8 * 3600e3), dow = d.getUTCDay(), hm = d.getUTCHours() * 100 + d.getUTCMinutes();
    if (dow === 0 || dow === 6) return false;
    return (hm >= 915 && hm <= 1135) || (hm >= 1255 && hm <= 1505);
  };
  var pollHold = async function (judge) {
    if (disposed || busy.hold) return false;
    var doJudge = judge !== false;
    var codes = [];
    rules.forEach(function (r) { var c = keyOf(r.code); if (c && c !== '*' && codes.indexOf(c) < 0) codes.push(c); });
    if (!codes.length) return false;
    var got = false;
    busy.hold = true;
    try {
      var r = await K.quote.realtime(codes);
      if (disposed) return false;
      var qmap = (r && r.quotes) || null;
      if (!qmap || !Object.keys(qmap).length) {
        // 2026-10-14：主通道（main.js 腾讯）偶尔整批返回空 ⇒ 走兜底脚本再取一次，
        // 否则持仓格会变成一片 "--"，等于雷达瞎了
        // ★2026-10-15 修：兜底脚本走的是腾讯 `qt.gtimg.cn/q=`，**代码必须带市场前缀**
        //   （实测 `--quotes 605258,002498` → {"ok":false,"n":0}；`sh605258,sz002498` → 3 条）。
        //   这里过去直接传 6 位纯代码 ⇒ **兜底从来没生效过**（主通道一挂，持仓格就永远 "--"）。
        var fbq = await mkPyRun(['--quotes', codes.map(tkOf).join(',')]);
        if (disposed) return false;
        if (fbq && fbq.ok && fbq.map && Object.keys(fbq.map).length) { qmap = fbq.map; quoteSrc = '兜底'; }
      }
      if (qmap) {
        for (var k in qmap) { if (Object.prototype.hasOwnProperty.call(qmap, k)) quotes[keyOf(k)] = qmap[k]; }
        at = Date.now();
        got = true;
      }
      if (got && doJudge) {
        // 急拉急跌（相邻两轮）
        codes.forEach(function (c) {
          var q = qGet(c); if (!q) return;
          var p = Number(q.price); if (!isFinite(p) || p <= 0) return;
          var pv = prevPx[c];
          if (pv && Math.abs(p - pv) / pv >= 0.006) {
            var nm = (rules.filter(function (x) { return keyOf(x.code) === c; })[0] || {}).name || c;
            var up = p > pv;
            if (cool('mv' + c, 60000)) push({ kind: up ? 'opp' : 'risk', tag: up ? '急拉' : '急跌', code: c, name: nm, title: nm + ' ' + (up ? '+' : '') + f2((p - pv) / pv * 100) + '%', text: '1 轮内从 ' + f2(pv, 3) + ' → ' + f2(p, 3) + '（现价 ' + f2(p) + '）' });
          }
          prevPx[c] = p;
        });
        // 规则（上升沿）
        rules.forEach(function (r) {
          if (r.on === false || r.code === '*') return;
          var q = qGet(r.code); if (!q) return;
          var cur = r.t === 'turn' ? Number(q.turn) : r.t === 'pct' ? Number(q.pct) : Number(q.price);
          if (!isFinite(cur)) return;
          var k = keyOf(r.code) + '|' + r.t + '|' + r.op + '|' + r.v;
          var hit = r.op === 'gte' ? cur >= Number(r.v) : cur <= Number(r.v);
          if (hit && !rdState[k]) {
            rdState[k] = true;
            var down = r.op === 'lte';
            push({ kind: down ? 'risk' : 'opp', tag: r.tag || '持仓', code: keyOf(r.code), name: r.name, title: (r.name || r.code) + ' ' + f2(cur) + (r.t === 'p' ? '' : '%'), text: r.note || '触发规则' });
          } else if (!hit && rdState[k]) rdState[k] = false;
        });
        saveRdState();   // ★2026-10-15：规则上升沿落盘 —— 重载后"条件仍成立"的规则不会再响一次铃
      }
      paintHolds();
    } catch (e) { wbWarn(e) }
    busy.hold = false;
    return got;
  };
  var pollRank = async function () {
    if (disposed || busy.rank) return false;
    busy.rank = true;
    try {
      var r = await K.market.rank({ type: 'up', pages: 1, sort: 'pct' });
      if (disposed) return false;
      var list = (r && r.list) || [];
      rankSrc = (r && r.fromCache) ? '缓存' : '';
      if (!list.length || (r && r.fromCache)) {
        // 东财 clist 拿不到（或只是回放缓存）⇒ 用新浪实时榜兜底，比"看昨天的缓存"强得多
        var frk = await mkPyRun(['--rank', 'up', '--pages', '1']);
        if (disposed) return false;
        if (frk && frk.ok && frk.list && frk.list.length) {
          list = frk.list;
          rankSrc = frk.src === 'sina' ? '新浪' : '东财';
        }
      }
      if (!list.length) { err = '榜单暂无数据'; paintTop(); busy.rank = false; return false; }
      err = '';
      // 涨停潮
      var lim = list.filter(function (x) { return x.atLimit; });
      var n = lim.length;
      if (rankPrev && n - rankPrev >= 3) push({ kind: 'opp', tag: '涨停潮', title: '涨停/触板新增 ' + (n - rankPrev) + ' 只', text: '当前榜内 ' + n + ' 只触板（涨幅 ≥ limit×0.92）⇒ 情绪升温', quiet: false });
      rankPrev = n;
      // 关键词联动（"后缀电子"这类群涨）
      KW.forEach(function (kw) {
        var g = list.filter(function (x) { return x.name && x.name.indexOf(kw) >= 0 && Number(x.pct) >= 4; });
        if (g.length < 3) return;
        if (!cool('kw' + kw, 180000)) return;
        g.sort(function (a, b) { return Number(b.pct) - Number(a.pct); });
        var avg = g.reduce(function (s, x) { return s + Number(x.pct); }, 0) / g.length;
        push({ kind: 'opp', tag: '板块联动', title: kw + ' × ' + g.length + ' 只集体走强（均 ' + f2(avg) + '%）', text: g.slice(0, 6).map(function (x) { return x.name + ' ' + f2(x.pct) + '%' + (x.atLimit ? '(板)' : ''); }).join('、'), extra: '⇒ 同链条个股，留意补涨/联动', quiet: false });
      });
      // ---- 机会判定（2026-10-14 改口径）----
      // 旧：涨幅 2~7% + 换手≥5% + 未封板 + 市值 20~200 亿（四道门槛 ⇒ 涨 8% 的强势票、涨停票反被丢掉）
      // 新：**pct > 0 全部算机会**，一只不漏地进「机会池」；只按强度分档，弹窗只推 A/B 两档。
      var nowTs = Date.now(), freshA = [], freshB = [];
      oppTier.A = oppTier.B = oppTier.C = oppTier.D = 0;
      list.forEach(function (x) {
        var pct = Number(x.pct);
        if (!(pct > 0)) return;
        var code = keyOf(x.code);
        if (noBuy(code)) return;                                     // 创业板/科创板：只作板块参考，不进机会
        var tier = tierOf(x);
        var prev = oppPool[code];
        // hist：最近 8 次采样涨幅（打分要用它识别"冲高回落 / 连续走弱"）；
        // atLimit/limitPct 也带上 —— 打分的动作分类（已封板 vs 冲板中）全靠它
        var hist = ((prev && prev.hist) ? prev.hist : []).concat([pct]).slice(-8);
        oppPool[code] = {
          code: code, name: x.name, pct: pct, price: Number(x.price), turn: Number(x.turn),
          mcap: Number(x.mcap), tier: tier, ts: nowTs, first: prev ? prev.first : nowTs,
          hit: (prev ? prev.hit : 0) + 1, atLimit: !!x.atLimit, limitPct: Number(x.limitPct) || 0,
          hist: hist
        };
        oppTier[tier]++;
        if (tier !== 'A' && tier !== 'B') return;                    // C/D 只进池，不弹窗
        if (!cool((tier === 'A' ? 'opa' : 'opb') + code, tier === 'A' ? 300000 : 600000)) return;
        (tier === 'A' ? freshA : freshB).push(x);
      });
      var byPct = function (a, b) { return Number(b.pct) - Number(a.pct); };
      freshA.sort(byPct); freshB.sort(byPct);
      freshA.slice(0, 2).forEach(function (x) {
        push({ kind: 'opp', tag: '机会票 · 涨停/触板', code: x.code, name: x.name,
          title: x.name + ' +' + f2(x.pct) + '%　封板/触板',
          text: '现价 ' + f2(x.price) + '　换手 ' + f2(x.turn) + '%　市值 ' + f2(Number(x.mcap) / 1e8, 1) + ' 亿',
          extra: '⇒ 已进机会池（A 档）' });
      });
      freshB.slice(0, 2).forEach(function (x) {
        push({ kind: 'opp', tag: '机会票 · 急拉', code: x.code, name: x.name,
          title: x.name + ' +' + f2(x.pct) + '%',
          text: '现价 ' + f2(x.price) + '　换手 ' + f2(x.turn) + '%　市值 ' + f2(Number(x.mcap) / 1e8, 1) + ' 亿',
          extra: '⇒ 已进机会池（B 档）' });
      });
      var nPool = Object.keys(oppPool).length;
      if (nPool && cool('oppsum', 120000)) {
        push({ kind: 'info', tag: '机会池',
          title: '池内 ' + nPool + ' 只在拉涨（涨停 ' + oppTier.A + ' · 急拉 ' + oppTier.B + ' · 温和 ' + oppTier.C + ' · 微涨 ' + oppTier.D + '）',
          text: '口径：只要在拉涨就全部算机会、一只不漏进池并落库；弹窗只推 A/B 两档（A 5 分钟、B 10 分钟冷却）',
          quiet: true });
      }
      paintTop();
      paintOpp();
    } catch (e) { wbWarn(e) }
    busy.rank = false;
    return true;
  };
  var rankSrc = '', boardSrc = '', quoteSrc = '';   // 非"东财/主通道"时才亮出来（降级可见）
  var pollBoard = async function () {
    if (disposed || busy.board) return false;
    busy.board = true;
    try {
      var data = await mkPyRun(['--boards']);
      if (disposed) return false;
      if (!data || !data.ok) { err = '板块数据源不可用'; paintTop(); busy.board = false; return false; }
      boardSrc = data.src === 'sina' ? '新浪' : '';
      var all = [];
      (data.ind || []).forEach(function (b) { all.push({ kind: 'ind', c: b.c, n: b.n, p: Number(b.p), m: Number(b.m), u: b.u, dn: b.dn, ld: b.ld, lp: Number(b.lp) }); });
      (data.con || []).forEach(function (b) { all.push({ kind: 'con', c: b.c, n: b.n, p: Number(b.p), m: Number(b.m), u: b.u, dn: b.dn, ld: b.ld, lp: Number(b.lp) }); });
      all = all.filter(function (b) { return b.c && isFinite(b.p); });
      all.sort(function (a, b) { return b.p - a.p; });
      boards = all;
      err = '';
      var now = Date.now();
      all.forEach(function (b) {
        var h = bHist[b.c] || (bHist[b.c] = []);
        h.push({ p: b.p, ts: now });
        if (h.length > 40) h.shift();
        // 60 秒基准对比 ⇒ 板块急拉
        var base = null;
        for (var i = h.length - 1; i >= 0; i--) { if (now - h[i].ts >= 55000) { base = h[i]; break; } }
        if (base) {
          var d = b.p - base.p;
          if (d >= (b.kind === 'con' ? 1.0 : 0.8) && cool('bd' + b.c, 150000)) {
            push({ kind: 'opp', tag: '板块急拉', title: b.n + ' +' + f2(b.p) + '%（60 秒 +' + f2(d) + '）', text: '主力 ' + f2(b.m / 1e8, 1) + ' 亿　涨' + b.u + '/跌' + b.dn + (b.ld ? '　领涨 ' + b.ld + ' ' + f2(b.lp) + '%' : ''), extra: '⇒ 同板块个股可能快速跟上' });
          } else if (d <= -(b.kind === 'con' ? 1.0 : 0.8) && b.p < -1 && cool('bdd' + b.c, 300000)) {
            push({ kind: 'risk', tag: '板块走弱', title: b.n + ' ' + f2(b.p) + '%（60 秒 ' + f2(d) + '）', text: '主力 ' + f2(b.m / 1e8, 1) + ' 亿 ⇒ 持仓若属该链条应减' , quiet: true });
          }
        }
      });
      paintBoards(); paintTop();
    } catch (e) { err = '板块解析失败'; paintTop(); }
    busy.board = false;
    return true;
  };
  var loadRules = async function () {
    try {
      var rows = await K.mem.list('alert_rules');
      var row = (rows || [])[0];
      if (row) {
        rulesId = row.id;
        var p = JSON.parse(row.content || '[]');
        if (Array.isArray(p) && p.length) { rules = p.filter(function (x) { return x && x.code && x.code !== '*' && x.t !== 'b'; }); paintTop(); paintHolds(); return; }
      }
    } catch (e) { wbWarn(e) }
    rules = DEFAULTS.map(function (x) { return Object.assign({}, x); });
    paintTop(); paintHolds();
  };
  var saveCfg = function () { try { localStorage.setItem(CFG_KEY, JSON.stringify(cf)); } catch (e) { wbWarn(e) } };
  // ---------------- 启动 ----------------
  paintTop(); paintFlash(); paintHolds(); paintOpp(); paintEvents(); paintBoards();
  loadRules();
  // 2026-10-15：休市也要有一次"收盘快照" —— 只填数、不判定（judging=false ⇒ push 静默、不响铃）。
  //   为什么：晚上打开面板（用户 20:56 就在看持仓）时，原来持仓格全是「--」、板块 0 个、机会池 0 只，
  //   看起来像面板坏了/没更新。口径与「提示」页一致（那边也是"休市只取一次数把当前值填上"）。
  //   ⚠ 实测（2026-10-15 21:04 休市）：行情快照 ✓（三只持仓卡显示收盘价）、板块 ✓（224 个）、
  //   涨幅榜也能拿到（21:12 画面「机会池 57 只 · 数据源 榜:新浪 板块:新浪」）—— 第一次取数只是比板块慢一拍，
  //   所以榜/板块各留 3 次重试是对的（原来我误记成"休市拿不到"，21:12 的实拍已更正）。
  //   行情快照也**必须有上限**：失败了会连带走 `mkPyRun(--quotes)` 兜底（＝起一个 python 进程），
  //   若整夜断网还无限重试就是每 1.5 秒起一个进程 ⇒ 5 次拿不到就放弃（夜间本来就只是补个收盘价）。
  var OFF_HOLD_TRIES = 5;
  var offShot = { hold: false, holdTry: 0, rank: 0, board: 0 };
  var lastRulesAt = 0;   // ★2026-10-16：休市时规则表读取降到 5 分钟一次（盘中仍 60 秒）
  var offShotReset = function () { offShot.hold = false; offShot.holdTry = 0; offShot.rank = 0; offShot.board = 0; };
  var tickFast = async function () {
    if (disposed || cf.paused) return;
    if (!isTradingNow()) {
      if (!offShot.hold && offShot.holdTry < OFF_HOLD_TRIES) {
        offShot.holdTry++;
        judging = false;
        if (await pollHold(false)) offShot.hold = true;
      }
      paintTop(); return;
    }
    offShotReset(); judging = true;
    await pollHold(true);
  };
  var tickRank = async function () {
    if (disposed || cf.paused) return;
    if (!isTradingNow()) {
      if (offShot.rank >= 3) return;
      offShot.rank++; judging = false; await pollRank(); return;
    }
    judging = true; await pollRank();
  };
  var tickBoard = async function () {
    if (disposed || cf.paused) return;
    if (!isTradingNow()) {
      if (offShot.board >= 3) return;
      offShot.board++; judging = false; await pollBoard(); return;
    }
    judging = true; await pollBoard();
  };
  // ---- 系统通知自检（每 6 小时最多一次，2026-10-14）----
  // 「系统通知开着却没弹窗」时用它定性：结果写进 ntfDiag，显示在「🪟 系统通知」按钮上（✓ 正常 / ⚠ 原因）。
  try {
    var NTF_TEST_KEY = 'radar_ntf_test_v1';
    var lastNtfTest = Number(localStorage.getItem(NTF_TEST_KEY) || 0);
    if (cf.notify && Date.now() - lastNtfTest > 6 * 3600e3) {
      localStorage.setItem(NTF_TEST_KEY, String(Date.now()));
      setTimeout(function () {
        if (!disposed) sysNotify('盘中雷达 · 通知自检', '看到这条桌面横幅 = 系统通知正常；没看到 = Windows 把横幅拦了（通知多半只进了通知中心）');
      }, 2500);
    }
  } catch (e) { wbWarn(e) }
  timers.push(setInterval(tickFast, 1500));
  timers.push(setInterval(tickRank, 5000));
  timers.push(setInterval(tickBoard, 9000));
  // ---- 数据仓库落库（2026-10-14 建）：每 30 秒把榜单 + 机会池写进 data\stock\warehouse.db，
  //      板块每两轮（60 秒）一次。"当时它是什么样"从此可回放，东财被封也不影响历史。
  var tickWH = async function () {
    if (disposed || cf.paused || !isTradingNow()) return;
    var r = await mkPyRun(['--snap-rank', '--pages', '1'], MK_WH);
    if (r && r.ok) { whSt.ts = Date.now(); whSt.n++; whSt.err = ''; }
    else whSt.err = (MK_LAST.args ? MK_LAST.args[0] + ' ' : '') + (MK_LAST.err || '落库失败');
    if (whSt.n % 2 === 1) await mkPyRun(['--snap-boards'], MK_WH);
    // 口径对账：把本侧机会池只数、**其中买不了的板有几只**、池子档位构成写进仓库 pool_audit。
    // 硬指标只有一个：`--bad` 必须恒为 0（说明 MK_NOBUY 过滤有效且与 warehouse.py 的 NOBUY 同步）。
    // ⚠ 两边的池子只数**不要求相等**：DB 池是跨批次累计，JS 池是本次会话内存，刷新面板即清零。
    var cnt = { A: 0, B: 0, C: 0, D: 0 }, nBad = 0;
    Object.keys(oppPool).forEach(function (k) {
      var t = oppPool[k].tier;
      if (cnt[t] != null) cnt[t]++;
      if (noBuy(k)) nBad++;
    });
    await mkPyRun(['--audit', String(Object.keys(oppPool).length), '--bad', String(nBad),
      '--tier', [cnt.A, cnt.B, cnt.C, cnt.D].join(',')], MK_WH);
    paintTop();
  };
  timers.push(setInterval(tickWH, 30000));
  if (isTradingNow()) setTimeout(tickWH, 6000);
  timers.push(setInterval(function () {
    // ★2026-10-16（用户："非开盘的时间没必要一直刷新"）：休市没必要每分钟读一次规则表 —— 改成 5 分钟一次；
    //   盘中仍 60 秒（AI 在会话侧改了记忆里的规则，一分钟内就反映到面板）。
    if (!isTradingNow() && Date.now() - lastRulesAt < 300000) return;
    lastRulesAt = Date.now();
    loadRules();
  }, 60000));
  tickFast();
  if (isTradingNow()) { tickRank(); tickBoard(); }
  var rdStop = function () {
    disposed = true;
    timers.forEach(function (t) { clearInterval(t); });
    timers = [];
  };
  // 合并页用：把雷达命中接到页面顶部的置顶横幅（2026-10-14）
  rdStop.setBridge = function (fn) { bridge = fn; };
  return rdStop;
};

// 独立面板形态（scenarios 里 type="radar" 时用）；同一份实现也被「选股建议 · 🛰️ 雷达」页签复用
// radar 已拆到 renderers-dev.js（2026-11-27 · M2，找它去那个文件）

// harness 已拆到 renderers-dev.js（2026-11-27 · M2，找它去那个文件）

// ============ code-urls（程序开发场景「网址」）：项目相关网址的实时状态（点击用系统浏览器打开）============
// 数据来自场景 json：meta.urls = [{ name, url, note? }] —— 换项目只改 json，不动渲染器。
// 只用宿主通用能力：app.site.probe（主进程发 HTTP，绕开渲染器跨域限制）/ app.site.open（系统浏览器打开）。
// 首个用户：code-dev 场景「网址」窗口（取代原来那个空的「项目管理」预留位）。
// code-urls 已拆到 renderers-dev.js（2026-11-27 · M2，找它去那个文件）
// dispatch-board 已拆到 renderers-dev.js（2026-11-27 · M2，找它去那个文件）
// file 已拆到 renderers-devfiles.js（2026-11-27 · M2，找它去那个文件）

// ---------- 右上角：文档树（目录＝单击进入，文件＝单击交给左窗预览，双击＝系统程序打开）----------
// review-files 已拆到 renderers-devfiles.js（2026-11-27 · M2，找它去那个文件）

// ---------- 左上角：文档预览（渲染 md；单击右上文档即在此打开；文档内相对链接原地跟读）----------
// review-doc 已拆到 renderers-devfiles.js（2026-11-27 · M2，找它去那个文件）

// ==========================================================================================
// 2026-10-26（宿主）：新场景「记忆」——左边大窗口把记忆系统做成 3D 神经元网络（节点=场景/技能/记忆文档，
//   连线=所有权与依赖），右边窄条 = AI 会话。本渲染器只读共享记忆与技能目录，不改任何文件。
//   · 3D 用 canvas 2D 自己投影（不引三方库，CSP script-src 'self' 也引不进来）
//   · 数据源：_共享记忆\索引.json + areas\*.md + 冲突.md + _待办.md + _跨场景通知.md + 技能 SKILL.md
//   · 交互：拖拽旋转 / 滚轮缩放 / 悬停高亮邻居 / 点击看详情（可定位文件）/ 搜索过滤 / 自转开关
// ==========================================================================================
// neuron 已拆到 renderers-neuron.js（2026-11-27 · M2，找它去那个文件）

// ---- git 面板（程序开发场景）：照 IDEA 的 Git 工具窗交互 ----
//   结构：工具栏（刷新 · 分支选择 · 过滤 · fetch）→ 选项卡（变更 / 历史）→ 内容。
//   历史：左提交列表（图谱点 + 摘要 + 作者·时间），右详情（提交信息 + 改动文件，点文件看 diff）。
//   变更：文件列表（状态字母 + 路径），点一行在预览面板看 diff。
// git 已拆到 renderers-git.js（2026-11-27 · M2，找它去那个文件）
// feature-board 已拆到 renderers-feature.js（2026-11-27 · M2，找它去那个文件）
// feature-config 已拆到 renderers-feature.js（2026-11-27 · M2，找它去那个文件）
// feature-triage 已拆到 renderers-feature.js（2026-11-27 · M2，找它去那个文件）

/* ══════════════════════════════════════════════════════════════════
   程序开发 · 全局搜索（2026-11-24）
   对标 IDEA Ctrl+Shift+F：在当前项目里找关键字，结果按文件分组；双击命中行 →
   预览面板打开对应文件并定位到行（renderers.view 的 show 新增 line/query）。
   数据面：window.app.file.search（主进程 kun:file:search，git grep / 目录遍历）。
   入口：文件面板内容区第一行常驻「🔍 全局搜索」，或 Ctrl+Shift+F 直接开弹窗。
   本面板是弹窗（场景 json 写 drawer:"modal"），不占网格；Ctrl+Shift+F 或文件面板入口打开。
   ══════════════════════════════════════════════════════════════════ */
// ---------- 程序开发右侧功能条（2026-11-24）----------
// 场景 json 的最右一列放这个面板：按钮只做“切换 / 打开”，不占会话面板的宽度。
//   kind = base  ：切回常驻面板（close 指定要收起的 swap 面板）
//   kind = drawer：切换一个抽屉 / swap 面板（target = 面板 id；再点一次收起）
// 未来加功能按钮只要往 meta.items 里追加一项；抽屉开合会广播 kun-drawer-change，按钮高亮自动同步。
// rail 已拆到 renderers-feature.js（2026-11-27 · M2，找它去那个文件）

// search 已拆到 renderers-feature.js（2026-11-27 · M2，找它去那个文件）
// feature-find 已拆到 renderers-feature.js（2026-11-27 · M2，找它去那个文件）
// feature-recent 已拆到 renderers-feature.js（2026-11-27 · M2，找它去那个文件）
// mem-review 已拆到 renderers-memory.js（2026-11-27 · M2，找它去那个文件）
// mem-inject 已拆到 renderers-memory.js（2026-11-27 · M2，找它去那个文件）
// skills-board 已拆到 renderers-memory.js（2026-11-27 · M2，找它去那个文件）


