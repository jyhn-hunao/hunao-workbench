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

// 2026-12-02（用户）：面板标题只起**区域标识**作用 —— 标题行不再渲染任何文字说明。
//   场景 json 里的 `sub` 仍是数据，但这里一律不读（别再往标题行拼功能说明 / 用法 / 操作提示）；
//   文件名、路径、连接状态这类「数据」由各渲染器自己挂，也不受这里影响。
function panelHead(title) {
  const head = el('div', 'panel-head');
  head.appendChild(el('span', 'panel-title', title));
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
  const head = panelHead(meta.title);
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







// reserved 已拆到 renderers-ops.js（2026-11-27 · M2，找它去那个文件）




// view 已拆到 renderers-view.js（2026-11-27 · M2，找它去那个文件）

// msgflow 已拆到 renderers-msgflow.js（2026-11-27 · M2 解耦，找它去那个文件）

// chan 已拆到 renderers-chan.js（2026-11-27 · M2 解耦，找它去那个文件）

// channels 已拆到 renderers-social.js（2026-11-27 · M2，找它去那个文件）


// embed 已拆到 renderers-social.js（2026-11-27 · M2，找它去那个文件）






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
  // ---- 模型平台控制台（2026-12-03）----
  // 入口：顶栏「工具」弹窗 + 底部余额悬浮卡；hidden ⇒ 不占顶栏图标位，noWarm ⇒ 用到才加载。
  // 登录态落在各自 persist:webai-<key> 分区，与对话那条链路隔离；首次登录后可长期复用。
  { key: 'ds-platform', name: 'DeepSeek 开放平台', icon: 'assets/webai/deepseek.png', fallback: 'D',
    url: 'https://platform.deepseek.com/usage', userAgent: 'chrome', noWarm: true, hidden: true,
    tip: '余额 / 充值 / API 密钥' },
  { key: 'qwen-console', name: '千问 · 阿里云百炼', icon: 'assets/webai/tongyi.png', fallback: '千',
    url: 'https://bailian.console.aliyun.com/', userAgent: 'chrome', noWarm: true, hidden: true,
    tip: '充值 / 余额 / API Key' },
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
// ★导出一份给画布节点复用★（用它的地方：本文件上面 renderers.flow 里的 openWebAi）。
// 为什么多这一行：画布那节要的是"打开某个站点的窗口"，而站点表 / webview 分区 / 登录态 /
//   ⏏ 释放内存全在这一节里管着 —— 画布只认这个入口，不碰里面的细节。
// 为什么挂 window 而不是让画布直接调 webAiToggle：⟳ 会**重新求值整个文件**（页面上下文不变），
//   挂 window 上每次重跑都会被新函数覆盖、不会留旧闭包；画布那边取不到时**当场出提示**，不会静默失败。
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

/** 底部场景栏当前高度（px）。2026-12-02 场景栏从窗口顶部挪到了底部：
 *  凡"贴鼠标 / 贴按钮向下弹"的浮层，可用底边都得减掉栏高 —— 否则菜单最后几项
 *  正好落进栏的区域，看着像被栏切掉。分离窗口（body.solo）栏不显示 ⇒ 返回 0。 */
function wbScenebarH() {
  var bar = document.getElementById('scenebar');
  if (!bar || bar.offsetParent === null) return 0;   // display:none（solo / 分离窗口）
  return bar.offsetHeight || 0;
}

/** 浮层 top 的夹取：场景栏以上、视口以内。y 是期望的顶边，h 是浮层高度。 */
function wbMenuTop(y, h) {
  var barH = wbScenebarH();
  return Math.max(8, Math.min(y, window.innerHeight - barH - h - 8));
}

/** 2026-12-02（用户）：场景标签**一律只显示图标**，文字改成悬浮提示（data-tip → 全局 .wb-tip）。
 *  不再按 active / hover / dragging 展开；keepOpen 参数只为兼容旧调用点保留。
 *  data-tip 从建标签时的 .tab-label 读一次（标签重建后会重新补）。 */
function applyTabCollapse(nav) {
  tabListOf(nav).forEach(function (t) {
    t.classList.add('tab-collapsed');
    if (!t.dataset.tip) {
      var lab = t.querySelector('.tab-label');
      if (lab) t.dataset.tip = String(lab.textContent || '').trim();
    }
    // 只有图标 ⇒ 屏幕阅读器靠 aria-label 认场景（label 是 display:none，读不到）
    if (!t.getAttribute('aria-label') && t.dataset.tip) t.setAttribute('aria-label', t.dataset.tip);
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

  // 2026-12-02（用户）：不再悬停展开标签 —— 文字只走悬浮提示（见文件末尾的全局 .wb-tip）。
  // 原来这里绑的 mouseover/mouseout 展开已删除；标签宽度固定，旧监听即使还在也只会切 class、不改宽度。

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
// ⚠ 这个文件是引擎的「节流检查点」，不是实时心跳（见 08-升级与改造清单\四道边界-落地评估 §9.1）。
//   超过窗口没写盘 ⇒ 判不出（busy:null），不得当成「空闲」——「我没看到」不等于「它没在跑」。
var GLOW_READ_WINDOW_S = 900;   // 状态文件 15 分钟没动过的会话不再读，状态记未知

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
//   busy 三态：true = 有一步开着 / 工具在飞；false = 文件新鲜且确定没在跑；null = 判不出（不存在 / 太旧 / 解析失败）
//   ⚠ null 不等于空闲：这是「没看到」，渲染层不得把它显示成「不忙」。
//   true/false 的判据：openStep 非空（有一步开着）/ pendingCalls 非空（工具在飞）；**只有文件够新时才认**
//   子代理兜底：它自己是子代理（rows.subagent.identity 有值）且状态文件 ≤20 秒前刚写过 ⇒ 也算在跑
//     （子代理两步之间的缝隙可能既没 openStep 也没 pendingCalls，纯靠上面两条会闪）
//   kids：父会话记录里 subagentCatalog.val.head.values[].childId = 它派出去的子会话 id
//     ⚠ 即使父会话文件已经"不新"也要采 catalog —— 子代理长时间在跑时父会话自己是不写盘的
async function glowReadState(sid, wantCatalog) {
  var out = { busy: null, kids: [] };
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
    for (var i = 0; i < kids.length && busy !== true; i++) {
      var kb = await busyOf(kids[i], seen);
      if (kb === true) busy = true;
      else if (kb === null && busy === false) busy = null;   // 子会话说"判不出" ⇒ 聚合也判不出
    }
    cache[sid] = busy;
    return busy;
  }
  var ids = Object.keys(S.sidByScene || {});
  for (var n = 0; n < ids.length; n++) {
    var sids = S.sidByScene[ids[n]] || [], busy = false;
    for (var k = 0; k < sids.length && busy !== true; k++) {
      var b2 = await busyOf(sids[k], {});
      if (b2 === true) busy = true;
      else if (b2 === null && busy === false) busy = null;   // 任一判不出 ⇒ 场景状态未知，不谎称空闲
    }
    var tab = glowTabEl(ids[n]);
    if (!tab) continue;                                    // 标签还没建出来 / 独立窗口里没有它
    // 三态落到 DOM：只有 true 才亮；null 记在 dataset 上供诊断（视觉不额外打扰）
    var on = tab.classList.contains('tab-working');
    if (busy === true) { if (!on) tab.classList.add('tab-working'); }
    else if (on) tab.classList.remove('tab-working');
    var wantGlow = busy === true ? 'busy' : (busy === null ? 'unknown' : 'idle');
    if (tab.dataset.glow !== wantGlow) tab.dataset.glow = wantGlow;   // 状态没变就不碰 DOM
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
// mem-review 已拆到 renderers-memory.js（2026-11-27 · M2，找它去那个文件）
// mem-inject 已拆到 renderers-memory.js（2026-11-27 · M2，找它去那个文件）
// skills-board 已拆到 renderers-memory.js（2026-11-27 · M2，找它去那个文件）



/* ══════════════════════════════════════════════════════════════════
   工作台全局悬浮提示（2026-12-02 · 用户）
   原生 title 是系统灰框，不能改样式、也没有工作台的配色；这里统一接管：
     · 读取 data-tip（工作台自定，优先级高）或 title（顺手把全壳的 title 一起接管）
     · 自绘 .wb-tip：深色玻璃 + accent 渐变竖条 + 箭头 + 阴影（浅色主题另给一套）
     · title 会在悬停时临时摘掉（否则原生灰框和自绘框一起出现），离开再原样放回
   位置：默认在元素下方 8~10px；下方放不下自动翻到上方（底部场景栏正好用这条）。
   只改本文件 + styles-widgets.css ⇒ 点 ⟳ 热更新即可，不用重启。
   ══════════════════════════════════════════════════════════════════ */
(function initWorkbenchTooltip() {
  try { if (typeof window.__wbTipCleanup === 'function') window.__wbTipCleanup(); } catch (e) { wbWarn(e) }
  var tip = null;
  var timer = 0;
  var curEl = null;
  var savedEl = null;
  var savedTitle = null;
  var SHOW_DELAY = 140;

  function ensureTip() {
    if (tip && tip.parentNode) return tip;
    tip = document.createElement('div');
    tip.className = 'wb-tip';
    tip.setAttribute('role', 'tooltip');
    document.body.appendChild(tip);
    return tip;
  }
  function textOf(el) {
    var t = el.getAttribute('data-tip');
    if (t == null) t = el.getAttribute('title');
    return String(t || '').trim();
  }
  function restoreTitle() {
    if (savedEl && savedTitle != null && !savedEl.getAttribute('title')) {
      savedEl.setAttribute('title', savedTitle);
    }
    savedEl = null;
    savedTitle = null;
  }
  function hide() {
    if (timer) { clearTimeout(timer); timer = 0; }
    curEl = null;
    restoreTitle();
    if (!tip) return;
    tip.classList.remove('is-on');
    // 等淡出结束再彻底藏起来；期间又显示就取消（检查 is-on）
    setTimeout(function () {
      if (tip && !tip.classList.contains('is-on')) tip.style.visibility = 'hidden';
    }, 150);
  }
  function place(el) {
    var r = el.getBoundingClientRect();
    var t = ensureTip();
    t.style.visibility = 'hidden';
    t.style.left = '0px';
    t.style.top = '0px';
    t.classList.add('is-on');
    var tw = t.offsetWidth;
    var th = t.offsetHeight;
    var left = r.left + r.width / 2 - tw / 2;
    var top = r.bottom + 10;
    var above = false;
    if (top + th > window.innerHeight - 8) {           // 下方不够 ⇒ 翻到上方
      top = r.top - th - 10;
      above = true;
    }
    if (top < 8) { top = Math.min(r.bottom + 10, window.innerHeight - th - 8); above = false; }
    left = Math.max(8, Math.min(left, window.innerWidth - tw - 8));
    var ax = Math.max(10, Math.min(r.left + r.width / 2 - left, tw - 10));
    t.style.left = Math.round(left) + 'px';
    t.style.top = Math.round(top) + 'px';
    t.style.setProperty('--tip-ax', Math.round(ax) + 'px');
    t.classList.toggle('is-above', above);
    t.style.visibility = 'visible';
  }
  function show(el) {
    var txt = textOf(el);
    if (!txt) return;
    var t = ensureTip();
    t.textContent = txt;
    // 摘掉原生 title（离开时放回），避免系统灰框和自绘框同时出现
    if (el.hasAttribute('title')) {
      savedEl = el;
      savedTitle = el.getAttribute('title');
      el.removeAttribute('title');
    }
    place(el);
  }
  function schedule(el) {
    if (curEl === el && timer === 0 && tip && tip.classList.contains('is-on')) return;
    if (timer) { clearTimeout(timer); timer = 0; }
    if (curEl !== el) { curEl = null; restoreTitle(); }
    timer = setTimeout(function () {
      timer = 0;
      if (!el.isConnected) return;
      show(el);
      curEl = el;
    }, SHOW_DELAY);
  }
  function targetOf(node) {
    if (!node || node.nodeType !== 1) return null;
    try { return node.closest('[data-tip], [title]'); } catch (e) { return null; }
  }
  function onOver(e) {
    var el = targetOf(e.target);
    if (!el) {
      if (!e.relatedTarget || !targetOf(e.relatedTarget)) hide();
      return;
    }
    if (e.relatedTarget && el.contains(e.relatedTarget)) return;   // 元素内部挪动不重来
    schedule(el);
  }
  function onOut(e) {
    var el = targetOf(e.target);
    if (!el) return;
    var to = e.relatedTarget;
    if (to && el.contains(to)) return;
    if (to && targetOf(to)) return;                                // 交给下一个元素的 over 接管
    hide();
  }
  function onDown() { hide(); }
  function onScroll() { hide(); }
  function onKey(e) { if (e.key === 'Escape') hide(); }

  document.addEventListener('mouseover', onOver, true);
  document.addEventListener('mouseout', onOut, true);
  document.addEventListener('pointerdown', onDown, true);
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('scroll', onScroll, true);
  window.addEventListener('blur', hide);
  window.addEventListener('resize', hide);

  window.__wbTipCleanup = function () {
    document.removeEventListener('mouseover', onOver, true);
    document.removeEventListener('mouseout', onOut, true);
    document.removeEventListener('pointerdown', onDown, true);
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('blur', hide);
    window.removeEventListener('resize', hide);
    hide();
    if (tip && tip.parentNode) tip.parentNode.removeChild(tip);
    tip = null;
  };
})();
