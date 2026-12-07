// renderer 主文件（2026-12-07 · 超线拆分后）
// 模型 / 工具 / 设置 / 标题栏 / 主题 / 余额 / 启动页 → renderer-panels.js
// 抽屉 / swap 面板 → renderer-drawer.js；init() 调用 → renderer-start.js
// 顶层声明一律用 var：刷新按钮会带时间戳重复加载本文件，const/let 重复声明会直接报错导致热更新失效
/* global HARNESS_READY_WAIT_MS, bootStageNow, initBalance, initBoot, initTheme, initTitlebar, loadHarness, mountDrawerPanels, setStatus, showView, watchHarnessReady */
// 工作台 — 渲染层外壳（场景切换 / 标题栏 / 热更新 / 插件·模型面板）
// 场景 0：DSH 引擎（默认初始界面，webview 内嵌，带 token）
// 场景 1..N：本地场景（scenarios/*.json 配置 + renderers.js 分发）
//
// 热更新约定：面板渲染器全部放在 renderers.js（挂 window.APP_RENDERERS / APP_RENDER_UTILS）。
// 点标题栏「刷新」→ 带时间戳重新加载 renderers.js + 重建当前场景面板，
// 不重载本页面 → harness webview 保持原样，对话不断。
//
// 注意：renderers.js 与外壳都挂在全局作用域，这里一律用 mk* / k* 别名，
// 避免与 renderers.js 里的 el/makePanel/... 顶层声明冲突。
'use strict';

const kUtils = () => window.APP_RENDER_UTILS;
const kRender = () => window.APP_RENDERERS || {};
const mkEl = (tag, cls, text) => kUtils().el(tag, cls, text);
const mkPanel = (meta) => kUtils().makePanel(meta);

// ---------- 统一确认框（2026-11-30）：替代 window.confirm 的系统灰弹窗 ----------
// 用法：window.__wbConfirm({ kind:'warn'|'danger'|'info', icon:'archive'|'trash', title, message, points:[], hint, okText, cancelText, danger })
//   → Promise<boolean>；Esc / 点遮罩 / 右上 × = 取消，Enter = 确定；warn / danger 时默认焦点落在「取消」上，防误触。
// ⛔ 类名只许用 wbd-*：旧版叫 wbc-*，和「客户与交付卡片墙」的 .wbc-card / .wbc-title / .wbc-count 撞名，
//    浅色主题下会被 html[data-theme] .wbc-card 抢走大阴影与圆角、鼠标移上去还会整块上浮 —— 别再改回去。
let wbdCloseCurrent = null;
let wbdSeq = 0;
const WBD_ICONS = {
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11.2v5"/><path d="M12 7.8h.01"/>',
  warn: '<path d="M12 4.2 20.6 19H3.4z"/><path d="M12 10v4.2"/><path d="M12 17.1h.01"/>',
  danger: '<circle cx="12" cy="12" r="9"/><path d="m9.2 9.2 5.6 5.6M14.8 9.2l-5.6 5.6"/>',
  archive: '<path d="M4 7.6h16"/><path d="M5.6 7.6v11.2h12.8V7.6"/><path d="M9.6 11.6h4.8"/>',
  trash: '<path d="M4.2 7h15.6"/><path d="M9.4 7V4.6h5.2V7"/><path d="m6.6 7 1 12.4h8.8L17.4 7"/>',
  export: '<path d="M12 4.4v10.4"/><path d="m7.8 10.6 4.2 4.2 4.2-4.2"/><path d="M5 18.6h14"/>'
};
function wbdSvg(name) {
  const d = WBD_ICONS[name] || WBD_ICONS.info;
  return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>';
}
function wbConfirm(opts) {
  const o = (typeof opts === 'string') ? { message: opts } : (opts || {});
  const kind = (o.kind === 'danger' || o.kind === 'warn' || o.kind === 'info') ? o.kind : 'info';
  const prevFocus = document.activeElement;
  return new Promise(function (resolve) {
    if (typeof wbdCloseCurrent === 'function') {
      try { wbdCloseCurrent(false); } catch (e) { wbWarn(e); }
    }
    const mask = mkEl('div', 'wbd-mask');
    const card = mkEl('div', 'wbd-card');
    card.dataset.kind = kind;
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    const titleId = 'wbd-title-' + (++wbdSeq);
    card.setAttribute('aria-labelledby', titleId);

    // 1. 右上关闭：除 Esc 外的第二出口，不抢主按钮的视线
    const closeX = mkEl('button', 'wbd-x');
    closeX.type = 'button';
    closeX.setAttribute('aria-label', '关闭');
    closeX.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="m6.5 6.5 11 11M17.5 6.5l-11 11"/></svg>';
    card.appendChild(closeX);

    // 2. 语义图标 + 标题 / 说明 / 影响清单 / 补充提示
    const head = mkEl('div', 'wbd-head');
    const ic = mkEl('span', 'wbd-ic');
    ic.innerHTML = wbdSvg(o.icon || kind);
    head.appendChild(ic);
    const copy = mkEl('div', 'wbd-copy');
    const title = mkEl('div', 'wbd-title', o.title || '请确认');
    title.id = titleId;
    copy.appendChild(title);
    const msg = String(o.message == null ? '' : o.message);
    if (msg) {
      const text = mkEl('div', 'wbd-sub');
      msg.split(/\n{2,}/).forEach(function (para) {
        if (!para.trim()) return;
        text.appendChild(mkEl('p', '', para));
      });
      copy.appendChild(text);
    }
    const points = Array.isArray(o.points) ? o.points.filter(function (p) { return p != null && String(p).trim(); }) : [];
    if (points.length) {
      const ul = mkEl('ul', 'wbd-points');
      points.forEach(function (p) { ul.appendChild(mkEl('li', '', String(p))); });
      copy.appendChild(ul);
    }
    if (o.hint) copy.appendChild(mkEl('div', 'wbd-hint', String(o.hint)));
    head.appendChild(copy);
    card.appendChild(head);

    // 3. 底栏：取消在左、主按钮在右（危险操作主按钮走 err 色）
    const foot = mkEl('div', 'wbd-foot');
    const cancel = mkEl('button', 'wbd-btn', o.cancelText || '取消');
    cancel.type = 'button';
    const ok = mkEl('button', 'wbd-btn wbd-btn-primary', o.okText || '确定');
    ok.type = 'button';
    foot.appendChild(cancel);
    foot.appendChild(ok);
    card.appendChild(foot);
    mask.appendChild(card);
    document.body.appendChild(mask);

    let done = false;
    function close(v) {
      if (done) return;
      done = true;
      if (wbdCloseCurrent === close) wbdCloseCurrent = null;
      window.removeEventListener('keydown', onKey, true);
      if (mask.parentNode) mask.parentNode.removeChild(mask);
      try { if (prevFocus && prevFocus.focus) prevFocus.focus(); } catch (e) { wbWarn(e); }
      resolve(!!v);
    }
    function onKey(ev) {
      if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); close(false); return; }
      if (ev.key === 'Tab') {
        ev.preventDefault(); ev.stopPropagation();
        const order = [closeX, cancel, ok];
        let i = order.indexOf(document.activeElement);
        i = (i + (ev.shiftKey ? order.length - 1 : 1)) % order.length;
        try { order[i].focus(); } catch (e) { wbWarn(e); }
        return;
      }
      if (ev.key !== 'Enter') return;
      const ae = document.activeElement;
      // 焦点已在按钮上时交给原生点击：焦点在「取消」上按 Enter 绝不能变成确定
      if (ae && ae.classList && (ae.classList.contains('wbd-btn') || ae.classList.contains('wbd-x'))) return;
      ev.preventDefault();
      ev.stopPropagation();
      close(true);
    }
    wbdCloseCurrent = close;
    closeX.addEventListener('click', function () { close(false); });
    cancel.addEventListener('click', function () { close(false); });
    ok.addEventListener('click', function () { close(true); });
    mask.addEventListener('mousedown', function (ev) { if (ev.target === mask) close(false); });
    window.addEventListener('keydown', onKey, true);
    setTimeout(function () {
      try { (o.danger || kind === 'warn' ? cancel : ok).focus(); } catch (e) { wbWarn(e); }
    }, 30);
  });
}
window.__wbConfirm = wbConfirm;

// ---------- 场景切换 ----------
const harnessView = document.getElementById('harness-view');
const scenarioView = document.getElementById('scenario-view');
// 场景舞台容器（每个场景一个 .scene-stage；活动场景的网格才带 id="grid"）
const stageHost = document.getElementById('scene-stages') || (function () {
  // 兜底：老 index.html 还没这层容器时自动建一个，别让整块界面起不来
  const box = document.createElement('div');
  box.id = 'scene-stages';
  scenarioView.insertBefore(box, scenarioView.firstChild);
  return box;
})();
const webview = document.getElementById('harness-webview');
const tabsNav = document.getElementById('scenario-tabs');

let currentTab = null;

// ---------- 拖放兜底（防止"拖文件进来 → 窗口跳走/像闪退"）----------
// 默认情况下，把文件拖到窗口上松开，Chromium 会导航到 file:// 那个文件，
// 整个工作台界面就被"顶掉"了（用户观感＝闪退）。
// 这里在 window 上兜住默认行为；真正要处理拖放的组件在自己的元素上监听
// （元素上的监听先执行，不受这里影响）。注意：内嵌的 webview（AI 面板）是独立
// webContents，它内部的拖放（例如把文件拖进对话框当附件）不受这里影响。
window.addEventListener('dragover', (e) => { e.preventDefault(); }, false);
window.addEventListener('drop', (e) => { e.preventDefault(); }, false);

// ---------- 左上角品牌区：悬停版本卡 ----------
// 实现在 renderers.js 的 decorateBrand()：放那边是因为它**可热更新**（点 ⟳ 就生效），
// 不必为了改版本卡重启 GUI；这里不再重复实现，避免两处同时写同一块 DOM。


// ---------- 热更新：带时间戳重载 styles.css + 板块数据 + 图标登记表 + renderers.js（不重载页面 → webview 对话保持） ----------
// 重载单个脚本：同一个 id 旧的先删掉，再带时间戳插入（缓存击穿必须带，否则改完看不见变化）
function reloadScriptOnce(src, id) {
  return new Promise((resolve) => {
    const old = id ? document.getElementById(id) : null;
    if (old) old.remove();
    const s = document.createElement('script');
    if (id) s.id = id;
    s.src = './' + src + '?t=' + Date.now();
    s.onload = () => resolve(true);
    s.onerror = () => resolve(false);
    document.head.appendChild(s);
  });
}
// 渲染分区重载（2026-11-27）：分区清单的唯一真源是 index.html 的 <script id="renderers-part-*">，
//   这里照着 DOM 重载，不再抄一份数组 —— 加分区只改 index.html 一处。
async function reloadRendererParts() {
  let nodes = [];
  try { nodes = Array.from(document.querySelectorAll('script[id^="renderers-part-"]')); } catch (e) { wbWarn(e); return false; }
  let ok = true;
  for (const n of nodes) {
    const src = String(n.getAttribute('src') || '').replace(/^\.\//, '').split('?')[0];
    if (!src) continue;
    const one = await reloadScriptOnce(src, n.id);
    if (!one) ok = false;
  }
  return ok;
}
async function hotReloadRenderers() {
  // 样式表同样带时间戳刷新，让样式改动热生效。
  // ⚠ 2026-11-27 起样式拆成 styles.css + styles-<组>.css 多个分区：只刷 styles.css 会让分区里的改动
  //   看着「没变化」。这里一次刷全部，`href*="styles"` 不会误伤 vendor/codemirror.css。
  try {
    const stamp = Date.now();
    document.querySelectorAll('link[rel="stylesheet"][href*="styles"]').forEach((l) => {
      const file = (l.getAttribute('href') || '').split('?')[0];
      if (!/styles(-[\w-]+)?\.css$/.test(file)) return;
      l.href = file + '?t=' + stamp;
    });
  } catch (e) { wbWarn(e) }
  // 2026-11-04：行情数据不随公开版发布，热加载已移除。
  // 2026-11-13：图标登记表（scene-icons.js）也必须先重载 —— 改 MAP / 新加场景图标后 ⟳ 就生效，
  //   不用重启壳。顺序不能反：renderers.js 一加载就执行 decorateScenarioIcons，读的是 window.WB_SCENE_ICONS。
  const libOk = await reloadScriptOnce('scene-icons.js', 'scene-icons-script');
  if (!libOk) console.warn('[图标] scene-icons.js 重载失败，沿用上一份登记表，继续更新渲染器');
  const okR = await reloadScriptOnce('renderers.js', 'renderers-script');
  // 2026-11-27：renderers.js 拆成「主文件 + renderers-<type>.js 分区」。主文件重建了 renderers 对象，
  //   分区必须跟着重挂一遍，否则 ⟳ 之后那些面板会整块变成「没有渲染器」。
  const okParts = await reloadRendererParts();
  if (!okParts) setStatus('渲染分区热更新失败，请重启 GUI', true);
  if (!okR) setStatus('渲染器热更新失败，请重启 GUI', true);
  return okR && okParts;
}

// 刷新按钮：热更新渲染器 + 重建当前场景（重新读取 scenarios/*.json）
async function reloadScene() {
  setStatus('正在热更新渲染器…', true);
  const ok = await hotReloadRenderers();
  if (!ok) return;
  // 渲染器整份换了：后台缓存场景里的面板还是旧代码画出来的 ⇒ 全部作废，下次进入冷建
  // （在 Harness 页按 ⟳ 时也作废，连"上次的活动场景"一起清掉）
  dropCachedStages(currentTab && currentTab !== 'harness' ? currentTab : '', true);
  if (currentTab && currentTab !== 'harness') {
    await loadScenario(currentTab, { force: true });
    setStatus('已刷新：' + currentTab, false);
  } else {
    setStatus('渲染器已热更新（Harness 场景无需重建）', false);
  }
}

// ---------- 插件 / 模型 弹窗 ----------
function openModal(title, bodyBuilder) {
  const mask = document.getElementById('modal-mask');
  const titleEl = document.getElementById('modal-title');
  const body = document.getElementById('modal-body');
  titleEl.textContent = title;
  // ⚠ 必须重置类名与滚动位置：所有弹窗共用这一个 #modal-body，各弹窗都是 classList.add(...)，
  //    只清 innerHTML 会让 set-modal-body / sk-body 一路累积 → 下一个弹窗被上一条样式误伤
  //    （技能弹窗的加宽规则就曾因此波及插件/模型弹窗）
  body.className = 'modal-body';
  body.scrollTop = 0;
  body.innerHTML = '';
  try { bodyBuilder(body); } catch (e) {
    body.appendChild(mkEl('div', 'stat-sub', '加载失败: ' + e.message));
  }
  mask.style.display = 'flex';
}
function closeModal() {
  document.getElementById('modal-mask').style.display = 'none';
}

async function showPlugins() {
  openModal('已安装插件', async (body) => {
    body.appendChild(mkEl('div', 'stat-sub', '正在读取插件目录…'));
    try {
      const r = await window.app.plugins.list();
      body.innerHTML = '';
      // 数据位置说明（核心原则：全部在项目文件夹，不落 C 盘）
      const info = mkEl('div', 'modal-note');
      info.appendChild(mkEl('div', 'modal-note-line', '📁 插件目录：' + r.pluginsDir));
      info.appendChild(mkEl('div', 'modal-note-line', '📁 dsh 数据目录：' + r.dataDir + '（项目文件夹，未使用 C 盘）'));
      body.appendChild(info);
      if (!r.plugins.length) {
        body.appendChild(mkEl('div', 'stat-sub', '插件目录下暂无自定义插件。'));
      }
      r.plugins.forEach(p => {
        const card = mkEl('div', 'plg-card');
        const top = mkEl('div', 'plg-top');
        top.appendChild(mkEl('span', 'plg-name', p.displayName || p.name));
        top.appendChild(mkEl('span', 'tag ok', 'v' + (p.version || '?')));
        card.appendChild(top);
        card.appendChild(mkEl('div', 'plg-desc', p.description || '(无描述)'));
        card.appendChild(mkEl('div', 'plg-path', p.path));
        // 插件自己的数据/配置目录（若存在，一并展示，强调本地化）
        if (p.cacheDir) card.appendChild(mkEl('div', 'plg-path', '🗄 数据缓存：' + p.cacheDir));
        if (p.configDir) card.appendChild(mkEl('div', 'plg-path', '⚙️ 配置：' + p.configDir));
        body.appendChild(card);
      });
      if (r.builtinCount != null) {
        body.appendChild(mkEl('div', 'stat-sub', '内置插件包 ' + r.builtinCount + ' 个（' + r.builtinDir + '），由 dsh 框架自带。'));
      }
    } catch (e) {
      body.innerHTML = '';
      body.appendChild(mkEl('div', 'stat-sub', '读取失败: ' + (e && e.message || e)));
    }
  });
}

// ---------- 技能弹窗：列出 DSH 技能目录（.dsh\skills） ----------
// 技能图标 = DSH 原生 skill 图标（说明书 + 闪光），与标题栏按钮保持一致
function skillSvg(size) {
  const s = size || 16;
  return '<svg width="' + s + '" height="' + s + '" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">'
    + '<path d="M12.5113 15.4067C12.4395 15.6249 12.1308 15.6249 12.059 15.4067L11.643 14.1416C11.454 13.567 11.0033 13.1164 10.4288 12.9274L9.16369 12.5113C8.94544 12.4395 8.94544 12.1308 9.16369 12.059L10.4288 11.643C11.0033 11.454 11.454 11.0033 11.643 10.4288L12.059 9.16369C12.1308 8.94544 12.4395 8.94544 12.5113 9.16369L12.9274 10.4288C13.1164 11.0033 13.567 11.454 14.1416 11.643L15.4067 12.059C15.6249 12.1308 15.6249 12.4395 15.4067 12.5113L14.1416 12.9274C13.567 13.1164 13.1164 13.567 12.9274 14.1416L12.5113 15.4067Z" fill="currentColor"/>'
    + '<path d="M9.02246 0.546878C9.9822 0.546878 10.7564 0.545403 11.374 0.612307C12.0042 0.680586 12.5515 0.826244 13.0273 1.17188C13.3052 1.37376 13.5501 1.61868 13.752 1.89649C14.0975 2.37225 14.2432 2.91984 14.3115 3.54981C14.3784 4.16727 14.377 4.94206 14.377 5.90137V8.51367C13.9611 8.29533 13.5071 8.13985 13.0273 8.06055V5.90137C13.0273 4.9121 13.0259 4.22322 12.9688 3.69532C12.9129 3.18044 12.8098 2.89782 12.6592 2.69043C12.5406 2.52724 12.3966 2.38326 12.2334 2.26465C12.026 2.11404 11.7437 2.0109 11.2285 1.95508C10.7005 1.89789 10.0122 1.89649 9.02246 1.89649H6.55371C5.56395 1.89649 4.87569 1.89787 4.34766 1.95508C3.83242 2.01092 3.55022 2.11398 3.34278 2.26465C3.17953 2.38329 3.03564 2.52719 2.91699 2.69043C2.76642 2.89782 2.66325 3.18042 2.60742 3.69532C2.55027 4.22322 2.54883 4.9121 2.54883 5.90137V10.0986C2.54883 11.0878 2.55031 11.7768 2.60742 12.3047C2.66326 12.8196 2.76642 13.1032 2.91699 13.3105C3.03558 13.4736 3.17966 13.6178 3.34278 13.7363C3.5502 13.8869 3.83265 13.9901 4.34766 14.0459C4.87568 14.1031 5.56398 14.1035 6.55371 14.1035H8.08399C8.27443 14.6025 8.55077 15.0585 8.89551 15.4541H6.55371C5.59402 15.4541 4.81976 15.4546 4.20215 15.3877C3.57204 15.3194 3.02468 15.1738 2.54883 14.8281C2.27111 14.6263 2.02606 14.3813 1.82422 14.1035C1.47883 13.6278 1.33293 13.08 1.26465 12.4502C1.19783 11.8327 1.19922 11.0579 1.19922 10.0986V5.90137C1.19922 4.94206 1.1978 4.16727 1.26465 3.54981C1.33295 2.91984 1.47867 2.37225 1.82422 1.89649C2.02613 1.61864 2.27098 1.37379 2.54883 1.17188C3.02472 0.826181 3.57197 0.6806 4.20215 0.612307C4.81976 0.545393 5.594 0.546877 6.55371 0.546878H9.02246ZM9.19629 9.14649H4.5459V7.84571H9.19629V9.14649ZM11.0303 6.10645H4.5459V4.80567H11.0303V6.10645Z" fill="currentColor"/>'
    + '</svg>';
}

async function showSkills() {
  openModal('技能（Skills）', async (body) => {
    body.classList.add('sk-body');
    body.appendChild(mkEl('div', 'stat-sub', '正在扫描技能目录…'));
    try {
      const r = await window.app.skills.list();
      body.innerHTML = '';
      const list = (r.skills || []);

      // 顶部工具条：数量 + 目录（悬停看全路径）+ 操作
      const bar = mkEl('div', 'sk-bar');
      const left = mkEl('div', 'sk-bar-left');
      left.appendChild(mkEl('span', 'sk-count', list.length ? list.length + ' 个技能' : '暂无技能'));
      const dir = mkEl('span', 'sk-dir', r.skillsDir);
      dir.title = r.skillsDir + '\n（引擎自动扫描：放进去即生效，无需重启）';
      left.appendChild(dir);
      bar.appendChild(left);
      const acts = mkEl('div', 'sk-bar-acts');
      // 2026-11-12：skills.open() 返回 {ok:false} 以前被丢掉 ⇒ 路径不存在时「点了没反应」；
      //   现在把失败直接写在按钮上（2.4 秒后复原），失败原因进 title
      const openSkill = async (btn, label, target) => {
        const res = await window.app.skills.open(target);
        if (res && res.ok === false) {
          btn.textContent = '⚠ 打不开：目录不存在';
          btn.title = res.err || ('路径不存在：' + target);
          setTimeout(() => { btn.textContent = label; }, 2400);
        }
      };
      const openBtn = mkEl('button', 'sk-btn primary', '📂 打开目录');
      openBtn.title = '在资源管理器打开技能目录';
      openBtn.addEventListener('click', () => openSkill(openBtn, '📂 打开目录', r.skillsDir));
      const docBtn = mkEl('button', 'sk-btn', '📖 存放说明');
      docBtn.title = '技能格式 / 字段 / 安装步骤';
      docBtn.addEventListener('click', () => openSkill(docBtn, '📖 存放说明', r.skillsDir + '\\_说明'));
      acts.appendChild(openBtn); acts.appendChild(docBtn);
      bar.appendChild(acts);
      body.appendChild(bar);

      // 空态：居中占位 + 引导
      if (!list.length) {
        const empty = mkEl('div', 'sk-empty');
        const ico = mkEl('div', 'sk-empty-ico');
        ico.innerHTML = skillSvg(38);
        empty.appendChild(ico);
        empty.appendChild(mkEl('div', 'sk-empty-t', '还没有技能'));
        empty.appendChild(mkEl('div', 'sk-empty-d',
          '把技能文件夹（内含 SKILL.md，frontmatter 至少要有 name 与 description）放进上面的目录即可——无需重启，放进来就能用。'));
        const tip = mkEl('div', 'sk-empty-code');
        tip.appendChild(mkEl('span', 'sk-empty-code-l', '格式'));
        tip.appendChild(mkEl('span', 'sk-empty-code-v', '技能名 / SKILL.md   或   技能名.md'));
        empty.appendChild(tip);
        body.appendChild(empty);
        return;
      }

      // 技能列表
      const grid = mkEl('div', 'sk-list');
      list.forEach((s) => {
        const card = mkEl('div', 'sk-card' + (s.valid ? '' : ' bad'));
        const head = mkEl('div', 'sk-head');
        const ico = mkEl('span', 'sk-ico');
        if (s.valid) ico.innerHTML = skillSvg(14); else ico.textContent = '⚠';
        head.appendChild(ico);
        head.appendChild(mkEl('span', 'sk-name', s.name || '(未命名)'));
        head.appendChild(mkEl('span', 'sk-chip', s.format === 'bundle' ? '目录包' : '单文件'));
        head.appendChild(mkEl('span', 'sk-state ' + (s.valid ? 'ok' : 'warn'), s.valid ? '可用' : '配置有误'));
        card.appendChild(head);
        if (s.description) card.appendChild(mkEl('div', 'sk-desc', s.description));
        if (s.whenToUse) {
          const when = mkEl('div', 'sk-when');
          when.appendChild(mkEl('span', 'sk-when-k', '适用'));
          when.appendChild(mkEl('span', 'sk-when-v', s.whenToUse));
          card.appendChild(when);
        }
        if (s.error) card.appendChild(mkEl('div', 'sk-err', s.error));
        const foot = mkEl('div', 'sk-foot');
        const path = mkEl('div', 'sk-path', s.file);
        path.title = s.file;
        foot.appendChild(path);
        const openFile = mkEl('button', 'sk-btn mini', '打开正文');
        openFile.title = '用系统默认编辑器打开 ' + s.file;
        openFile.addEventListener('click', () => window.app.skills.open(s.file));
        foot.appendChild(openFile);
        card.appendChild(foot);
        grid.appendChild(card);
      });
      body.appendChild(grid);
    } catch (e) {
      body.innerHTML = '';
      body.appendChild(mkEl('div', 'stat-sub', '读取失败: ' + (e && e.message || e)));
    }
  });
}


// 场景 1..N：渲染本地场景
// ---------- 场景暂存（2026-11-18） ----------
// 以前：每次切场景都 grid.innerHTML='' + 重建全部面板 ⇒ 每块 AI 面板的 <webview> 都要重新加载一遍引擎前端
//   （1~2 秒/块），切回来像"重开一遍"；连点一下已激活的标签也会整场重建。
// 现在：一个场景一个 stage（各自持有面板 DOM 与 webview），切走只隐藏、不销毁；回访直接显示原面板。
//   · 两层缓存（2026-12-03）：壳 = 面板骨架 + 非 webview 面板（一个场景几 MB）留得多；
//     guest = <webview>（一块 AI 面板 = 一个独立 persist 分区进程 + 一份引擎前端 + 一条 WS，150~400MB）留得少。
//     localStorage['wb.sceneCacheMax'] = 1~12（默认 9）= 壳数量
//     localStorage['wb.sceneGuestMax'] = 1~6（默认 3）= 同时存活的 webview 数量；活动场景永不休眠
//     1 = 只留当前场景（内存占用等同旧行为）
//   · id="grid" 只挂在活动 stage 的网格上 ⇒ renderers.js 里二十多处 getElementById('grid') 一行不用改
//   · 切走 / 切回广播 wb:scene-deactivate / wb:scene-activate（detail.sceneId），embed 等据此暂停/收起
//   · 面板渲染函数仍返回 cleanup（回收时调用）；切走不调用 cleanup，只有"淘汰 / 重建 / 分离"才调用
const SCENE_CACHE_MAX = (function () {
  try {
    const n = parseInt(window.localStorage.getItem('wb.sceneCacheMax') || '', 10);
    if (n >= 1 && n <= 12) return n;
  } catch (e) { wbWarn(e, 'sceneCacheMax') }
  return 9;
})();
const SCENE_GUEST_MAX = (function () {
  try {
    const n = parseInt(window.localStorage.getItem('wb.sceneGuestMax') || '', 10);
    if (n >= 1 && n <= 6) return Math.min(n, SCENE_CACHE_MAX);
  } catch (e) { wbWarn(e, 'sceneGuestMax') }
  return Math.min(3, SCENE_CACHE_MAX);
})();
const sceneStages = new Map();   // sceneId -> { id, name, el, grid, cleanups, alive, lastUsed, lastUsedAt, lifeOn, placeholder }
let hibernateQueue = [];         // 待休眠的 AI 面板（{ st, w }）：每片只拆一块，见 pumpHibernate
const scJsonCache = new Map();   // sceneId -> 场景 JSON 快照（冷建重新进入时不再读盘；force 重建会清）
let stageSeq = 0;                // LRU 序号
let activeStageId = '';          // 当前显示的本地场景（它的网格带 id="grid"）
let lastSceneSent = '';          // 上次报给主进程的工位（同场景重复 activate 不再写一次 当前场景.json）

function sceneLog(line) {
  try {
    if (window.app && window.app.diagLog) window.app.diagLog('[scene] ' + line);
    else console.info('[scene] ' + line);
  } catch (e) { wbWarn(e, 'sceneLog') }
}

function sceneLife(id, on) {
  try {
    window.dispatchEvent(new CustomEvent(on ? 'wb:scene-activate' : 'wb:scene-deactivate', { detail: { sceneId: id } }));
  } catch (e) { wbWarn(e) }
}

// 每个 stage 只发一次"亮 / 灭"，来回切时不会把通知刷成一片
function setStageLife(stage, on) {
  if (!stage || stage.lifeOn === on) return;
  stage.lifeOn = on;
  sceneLife(stage.id, on);
}

function activateStage(stage) {
  if (!stage) return;
  // 1. 其它舞台退场：撤 .active、交还 id="grid"、广播"灭"（embed 等外挂面板暂停播放）
  sceneStages.forEach(function (st) {
    if (st.id !== stage.id) {
      st.el.classList.remove('active');
      if (st.grid.id === 'grid') st.grid.removeAttribute('id');
      setStageLife(st, false);
    }
  });
  // 2. 新舞台上屏；id 只给活动的这一份
  stage.el.classList.add('active');
  stage.grid.id = 'grid';
  stage.lastUsed = ++stageSeq;
  stage.lastUsedAt = Date.now();   // 拆 guest 的宽限期按它算：刚离开的场景不立刻拆
  activeStageId = stage.id;
  setStageLife(stage, true);
  // 场景 A⇄B：旧 stage 里的 webview 必须立刻停车（Electron guest view 不认父级的透明）
  try { if (window.__dshParkSync) window.__dshParkSync(); } catch (e) { wbWarn(e) }
  // 3. 报给主进程「现在在哪个工位」：引擎侧场景记忆照它注入场景卡 + 改读该工位的 §〇。
  //    一个 agent 多工位 —— 会话不换、人格不换，只换工作面；写失败不影响界面（回落上次那份）。
  //    ⚠ 同一工位重复 activate（切视图回来 / 唤醒面板）不再写一次：那是一次 fs 写 + 能力表查询，白等。
  if (lastSceneSent !== stage.id) {
    lastSceneSent = stage.id;
    try { if (window.app && window.app.setActiveScene) window.app.setActiveScene(stage.id); } catch (e) { wbWarn(e) }
  }
  // 4. 休眠过 webview 的面板：切回来就地重挂（分区没变 ⇒ 会话 / 登录态都还在）
  const revived = reviveHibernatedPanels(stage);
  if (revived) sceneLog(stage.id + ' 唤醒 ' + revived + ' 块 webview 面板');
}

function suspendActiveStage() {   // 切去引擎视图：只暂停，不销毁（草稿 / 滚动 / 会话都留着）
  const st = activeStageId ? sceneStages.get(activeStageId) : null;
  if (st) setStageLife(st, false);
}
function resumeActiveStage() {
  const st = activeStageId ? sceneStages.get(activeStageId) : null;
  if (st) setStageLife(st, true);
}

function disposeStage(stage) {
  if (!stage) return;
  stage.alive = false;
  setStageLife(stage, false);
  // 这个 stage 里若有展开态面板，先按面板粒度收起（别把其它场景的展开态一起收掉）
  try {
    if (typeof collapsePanel === 'function' && stage.el) {
      stage.el.querySelectorAll('.panel').forEach(function (w) { collapsePanel(w); });
    }
  } catch (e) { wbWarn(e) }
  stage.cleanups.forEach(function (fn) { try { fn(); } catch (e) { wbWarn(e) } });
  stage.cleanups = [];
  // 只在 map 里还是"这一份"时才删：极少数时序下同 id 的新 stage 已经建好，不能把新的也删掉
  if (sceneStages.get(stage.id) === stage) {
    sceneStages.delete(stage.id);
    if (activeStageId === stage.id) activeStageId = '';
  }
  // 休眠队列里属于这份 stage 的条目一并作废（否则会对已拆的面板再跑一次）
  try { hibernateQueue = hibernateQueue.filter(function (it) { return it.st !== stage; }); } catch (e) { wbWarn(e) }
  try { stage.el.remove(); } catch (e) { wbWarn(e) }
}

// 场景 JSON / 渲染器 / 公司配置变了：别的缓存场景一律作废（下次进入再冷建），避免拿旧配置继续跑
function dropCachedStages(keepId, includeActive) {
  Array.from(sceneStages.keys()).forEach(function (id) {
    if (id === keepId) return;
    if (!includeActive && id === activeStageId) return;   // 活动场景默认不动（用户正看着）
    const st = sceneStages.get(id);
    if (st) {
      sceneLog('缓存作废 ' + id);
      disposeStage(st);
    }
  });
}

// 只留最近 SCENE_CACHE_MAX 个场景壳：超出按 lastUsed 淘汰最久没看的（活动场景永远不淘汰）。
// 壳很便宜（面板骨架 / 文件树 / 记忆图，一个场景几 MB）；贵的是里面的 <webview>，由 trimGuests 单独管。
function trimStages(keepId) {
  scheduleGuestTrim(keepId);
  if (sceneStages.size <= SCENE_CACHE_MAX) return;
  const victims = [];
  sceneStages.forEach(function (st) {
    if (st.id !== keepId && st.id !== activeStageId) victims.push(st);
  });
  victims.sort(function (a, b) { return a.lastUsed - b.lastUsed; });
  while (sceneStages.size > SCENE_CACHE_MAX && victims.length) {
    const v = victims.shift();
    sceneLog('淘汰壳 ' + v.id + '（壳缓存已满 ' + SCENE_CACHE_MAX + '）');
    disposeStage(v);
  }
}

// ---------- webview 级休眠（2026-12-03）----------
// 一个 AI 面板 = 一个独立 partition 的 guest 进程 + 一份引擎前端 + 一条到引擎的 WS 长连接，
// 实测 150~400MB（同机 10 个 renderer 合计 1.87GB）。壳留着只值几 MB，所以：壳留全部、webview 只留少量。
// 休眠 = 跑该面板的 cleanup（停掉注入 / 钉会话定时器）并把内容换成一句占位；唤醒 = 就地重挂同一块面板。
const HIBERNATE_TIP = '这块面板的 AI 窗口已关闭，切回本场景会自动重新加载（会话、草稿都在引擎里，不会丢）';

function stageGuestCount(stage) {
  try { return (stage && stage.el) ? stage.el.querySelectorAll('webview').length : 0; } catch (e) { return 0; }
}

// 只休眠 AI 面板：它才是 150~400MB 的重头；文件预览 / 视频这类面板内容里带状态，
// 一休眠就把用户正在看的文件丢了 —— 那类留在壳里，不值几个钱。
function hibernatableOf(stage) {
  const out = [];
  if (!stage || !stage.el) return out;
  Array.prototype.forEach.call(stage.el.querySelectorAll('.panel'), function (w) {
    if (w.__hibernated) return;
    if (!w.__meta || w.__meta.type !== 'harness') return;
    const body = w.querySelector('.panel-body');
    if (body && body.querySelector('webview')) out.push(w);
  });
  return out;
}

function hibernatePanel(stage, wrap) {
  if (!wrap || wrap.__hibernated) return false;
  if (!wrap.__meta || wrap.__meta.type !== 'harness') return false;
  const body = wrap.querySelector('.panel-body');
  if (!body || !body.querySelector('webview')) return false;
  const fn = wrap.__cleanup;
  if (typeof fn === 'function') {
    try { fn(); } catch (e) { wbWarn(e) }
    // 清掉 stage.cleanups 里的同一份：否则场景销毁时会对着已拆的面板再跑一遍
    if (stage && Array.isArray(stage.cleanups)) {
      const ci = stage.cleanups.indexOf(fn);
      if (ci >= 0) stage.cleanups.splice(ci, 1);
    }
  }
  try { delete wrap.__cleanup; } catch (e) { wbWarn(e) }
  body.innerHTML = '';                       // 摘掉 <webview> ⇒ guest 进程随之回收
  // 复用占位卡样式（detach-card）：居中、走设计令牌；别让人以为面板坏了
  const card = mkEl('div', 'detach-card hibernated');
  card.appendChild(mkEl('div', 'detach-card-ico', '☾'));
  card.appendChild(mkEl('div', 'detach-card-title', '面板已休眠（省内存）'));
  card.appendChild(mkEl('div', 'detach-card-sub', HIBERNATE_TIP));
  body.appendChild(card);
  wrap.__hibernated = true;
  return true;
}

function reviveHibernatedPanels(stage) {
  if (!stage || !stage.alive || !stage.el) return 0;
  let n = 0;
  Array.prototype.forEach.call(stage.el.querySelectorAll('.panel'), function (w) {
    if (!w.__hibernated) return;
    try {
      if (remountPanel(stage, w, w.__meta)) { delete w.__hibernated; n += 1; }
    } catch (e) { wbWarn(e) }
  });
  return n;
}

// 空闲回调：拆 guest 进程 = 同步销毁 webview + 主进程回收，整批做会把渲染线程钉住几百毫秒，
// 正好落在"刚切过来点工具栏"的时间窗里 ⇒ 点击全丢。所以一律排到浏览器空闲时，并且一次只拆一块。
function whenIdle(fn, timeout) {
  try {
    if (window.requestIdleCallback) { window.requestIdleCallback(function () { fn(); }, { timeout: timeout || 3000 }); return; }
  } catch (e) { wbWarn(e) }
  setTimeout(fn, 1200);
}

// 刚离开的场景给 30 秒宽限：来回切两个场景是最常见的操作，不该"刚走就拆、刚回来又建"，
// 拆和建两笔开销都比多留一个 guest 贵得多。
const GUEST_GRACE_MS = 30000;
let guestTrimTimer = null;

// 活动场景永不休眠；其余按 lastUsed 从旧到新，把超出 SCENE_GUEST_MAX 的部分排进休眠队列
function planTrim(keepId) {
  let total = 0;
  const rows = [];
  const nowMs = Date.now();
  sceneStages.forEach(function (st) {
    const n = hibernatableOf(st).length;
    if (!n) return;
    total += n;
    if (st.id === activeStageId || st.id === keepId) return;
    if (nowMs - (st.lastUsedAt || 0) < GUEST_GRACE_MS) return;   // 刚离开的仍在宽限期
    rows.push({ st: st, n: n });
  });
  if (total <= SCENE_GUEST_MAX) { hibernateQueue = []; return { total: total, pending: 0 }; }
  rows.sort(function (a, b) { return a.st.lastUsed - b.st.lastUsed; });
  const queue = [];
  let need = total - SCENE_GUEST_MAX;
  for (let i = 0; i < rows.length && need > 0; i++) {
    const list = hibernatableOf(rows[i].st);
    for (let k = 0; k < list.length && need > 0; k++) { queue.push({ st: rows[i].st, w: list[k] }); need -= 1; }
  }
  hibernateQueue = queue;
  return { total: total, pending: queue.length };
}

// 一次空闲只拆一块：剩下的一块一块排后续，体感上就是"后台慢慢收"，界面全程可点
function pumpHibernate() {
  guestTrimTimer = null;
  if (!hibernateQueue.length) return;
  const item = hibernateQueue.shift();
  try {
    if (!item.st || !item.st.alive) { /* 场景已被淘汰：这块不用管了 */ }
    else if (hibernatePanel(item.st, item.w)) {
      sceneLog('休眠 ' + item.st.id + ' 的 webview（剩 ' + hibernateQueue.length + ' 块待处理）· 壳保留');
    }
  } catch (e) { wbWarn(e) }
  if (hibernateQueue.length) { guestTrimTimer = setTimeout(function () { whenIdle(pumpHibernate); }, 300); return; }
  sceneLog('缓存现状 壳 ' + sceneStages.size + '/' + SCENE_CACHE_MAX + ' · AI webview '
    + countGuests() + '/' + SCENE_GUEST_MAX);
}

function countGuests() {
  let total = 0;
  sceneStages.forEach(function (st) { total += hibernatableOf(st).length; });
  return total;
}

function scheduleGuestTrim(keepId, delay) {
  if (guestTrimTimer) clearTimeout(guestTrimTimer);
  guestTrimTimer = setTimeout(function () {
    try {
      const r = planTrim(keepId);
      if (r && r.pending > 0) { whenIdle(pumpHibernate); return; }
      // 还被宽限挡着（total 仍超限但一块都没得拆）⇒ 过一会儿再看一眼，别让内存一直超着
      if (r && r.total > SCENE_GUEST_MAX) { scheduleGuestTrim(keepId, 10000); return; }
    } catch (e) { wbWarn(e); guestTrimTimer = null; }
  }, delay || 800);
}

// 预热：鼠标停在标签上 400ms，就把那个场景休眠中的 AI 窗口提前叫醒（隐藏着加载），
// 真点下去就是命缓存。多占一个 guest 换"点下去不等引擎前端"——上限 guestMax+1，不会无限加。
let prewarmTimer = null;
function schedulePrewarm(id) {
  if (prewarmTimer) clearTimeout(prewarmTimer);
  prewarmTimer = setTimeout(function () {
    prewarmTimer = null;
    try {
      const st = sceneStages.get(id);
      if (!st || !st.alive || st.placeholder || st.id === activeStageId) return;
      if (!hibernatableOf(st).length) return;          // 没有休眠面板 = 本来就热着
      let live = 0;
      sceneStages.forEach(function (x) { live += hibernatableOf(x).length; });
      if (live > SCENE_GUEST_MAX) return;              // 已经超了：不额外加内存
      const n = reviveHibernatedPanels(st);
      if (n) { st.lastUsed = ++stageSeq; st.lastUsedAt = Date.now(); sceneLog(id + ' 预热 ' + n + ' 块 AI 窗口'); }
    } catch (e) { wbWarn(e) }
  }, 400);
}

function createStage(id, sc, gridCols) {
  const wrap = mkEl('div', 'scene-stage');
  wrap.dataset.sceneId = id;
  const gridEl = mkEl('div', 'scene-grid');
  // 1. 列宽：4 列老布局清空内联样式，还原 CSS 默认（与旧 #grid 行为一致）
  // 2. 右侧工具条（type: rail，且贴着最右一列）：最后一列定宽 --rail-w，其余等分 —— 以前靠
  //    styles-dialogs.css 里一份写死场景 id 的选择器清单，新场景忘了登记就退回 1/N 宽列
  //    （股市场景 2026-12-03 实报）。现在按场景 JSON 现算，宽度只认 styles.css 的 --rail-w。
  const panels = (sc && Array.isArray(sc.panels)) ? sc.panels : [];
  const rail = panels.find(function (p) { return p && p.type === 'rail'; });
  const railOnRight = !!rail && Number(rail.col) === gridCols;
  if (gridCols === 4) {
    gridEl.style.gridTemplateColumns = '';
  } else if (railOnRight) {
    gridEl.style.gridTemplateColumns = 'repeat(' + (gridCols - 1) + ',minmax(0,1fr)) var(--rail-w, 32px)';
  } else {
    gridEl.style.gridTemplateColumns = 'repeat(' + gridCols + ',1fr)';
  }
  wrap.appendChild(gridEl);
  stageHost.appendChild(wrap);
  const stage = {
    id: id,
    name: (sc && sc.name) || id,
    sc: sc || null,          // 场景 JSON 快照：缓存命中时不再读盘（⟳ / 改 json 后走 force 重建刷新）
    el: wrap,
    grid: gridEl,
    cleanups: [],
    alive: true,
    lastUsed: 0,
    lastUsedAt: 0,
    lifeOn: false,
    placeholder: false
  };
  sceneStages.set(id, stage);
  return stage;
}

function collapsePanelSafely() {
  // 有面板处于「展开」态：先收起，撤掉它的 resize/ESC 监听与占位格（否则切走后残留）
  try { if (typeof collapsePanel === 'function') collapsePanel(); } catch (e) { wbWarn(e) }
}

function nextPaint() {
  return new Promise(function (resolve) {
    let done = false;
    const fin = function () { if (done) return; done = true; resolve(); };
    try {
      if (window.requestAnimationFrame) requestAnimationFrame(function () { setTimeout(fin, 0); });
      else setTimeout(fin, 0);
    } catch (e) { setTimeout(fin, 0); }
    // 窗口最小化时 rAF 可能一直不跑 ⇒ 最多 120ms 必须推进一块，别把场景卡在半截
    setTimeout(fin, 120);
  });
}


// 骨架先上屏 + 内容分两批挂载：比一次性建满少一次长任务，切场景不至于整窗"定住"
async function mountPanels(sc, stage) {
  const renderers = kRender();
  const panels = (sc && sc.panels) || [];
  const frames = [];
  const drawers = [];   // 不占网格的抽屉面板（见下面 mountDrawerPanels）
  const now = function () { return (window.performance && window.performance.now) ? window.performance.now() : Date.now(); };
  const t0 = now();
  const timings = [];
  // 1. 先建框（标题栏 / 徽标 / 展开按钮）：这一屏几乎瞬时出来
  for (let i = 0; i < panels.length; i++) {
    const p = panels[i];
    p.scenario = sc.id;   // 场景隔离：面板知道自己属于哪个场景（数据按场景分区）
    const f = mkPanel(p);
    frames.push(f);
    // 抽屉面板：不放进网格、也不占格子
    if (p.drawer) {
      drawers.push({ meta: p, frame: f });
      continue;
    }
    stage.grid.appendChild(f.wrap);
  }
  // 2. 内容分两批：AI 面板（harness）先挂 —— 它最慢（要等引擎前端整包加载），先挂先开始；
  //    其余面板下一帧一次挂完。原来"每块等一帧 + 每块刷一次状态栏"，7 块场景平白多 6 帧 + 6 次重绘，
  //    进度数字跳来跳去本身也是"一卡一卡"的观感来源。
  const mountOne = function (i) {
    const p = panels[i];
    const f = frames[i];
    const fn = renderers[p.type];
    if (!fn) { f.body.appendChild(mkEl('div', 'stat-sub', '未知面板类型: ' + p.type)); return; }
    const s = now();
    try {
      const cleanup = fn(f.body, p, f.head);
      if (typeof cleanup === 'function') {
        // 2026-11-30：面板级清理也挂到 wrap 上，换主会话时只重挂这一块，不整场重建；
        // stage.cleanups 仍保留同一份，场景销毁时统一收。
        f.wrap.__cleanup = cleanup;
        stage.cleanups.push(cleanup);
      }
    } catch (err) {
      f.body.appendChild(mkEl('div', 'stat-sub', '面板渲染失败: ' + err.message));
    }
    timings.push(p.id + ' ' + Math.round(now() - s) + 'ms');
  };
  const batch = async function (idx) {
    for (let k = 0; k < idx.length; k++) {
      if (!stage.alive) return false;
      mountOne(idx[k]);
    }
    return true;
  };
  const order = [];
  for (let i = 0; i < panels.length; i++) if (!panels[i].drawer) order.push(i);   // 抽屉内容首次打开才挂
  const firstBatch = order.filter(function (i) { return panels[i].type === 'harness'; });
  const restBatch = order.filter(function (i) { return panels[i].type !== 'harness'; });
  if (!await batch(firstBatch)) return;
  if (restBatch.length) {
    // 这一帧是"等浏览器把 AI 面板的加载排进去"的等待：主线程被 guest 创建占住时它能到 1 秒，
    // 单独计时记进明细 —— 否则明细里面板各 3~7ms，整场却 1000ms，看不出钱花在哪
    const w0 = now();
    await nextPaint();
    timings.push('等一帧 ' + Math.round(now() - w0) + 'ms');
    if (!await batch(restBatch)) return;
  }
  // 3. 抽屉面板装配（入口按钮 + 开合状态）；内容仍然等第一次打开才渲染
  try { mountDrawerPanels(stage, drawers); } catch (err) { bootFail('抽屉面板', err); }
  // 4. 纯自动流场景（json 里一个 col/row 都没写，如 oa-ops）：渲染完自己排格 + 拉伸补洞 ——
  //    否则"这块放不下就往下挪"会在半路留出一大块空洞，还把网格行数撑多、把所有面板一起压扁（2026-09-26 用户截图）。
  try { if (kUtils().packAutoGrid) kUtils().packAutoGrid(stage.grid); } catch (e) { wbWarn(e) }
  // 5. 慢的那次要能一眼看出是哪块拖的（原来只有整场毫秒数，2 秒尖峰无从定位）
  const cost = Math.round(now() - t0);
  if (cost >= 250) sceneLog(sc.id + ' 挂载明细 ' + cost + 'ms · ' + timings.join(' / '));
}

async function buildStage(id, sc, gridCols) {
  const old = sceneStages.get(id);
  if (old) disposeStage(old);            // ⟳ 刷新 / 换会话改绑后重建：先把旧的一份回收
  const stage = createStage(id, sc, gridCols);
  activateStage(stage);                  // 先上屏：骨架与内容量尺寸时才拿得到真实布局
  await mountPanels(sc, stage);
  return stage;
}

// ---- 多窗口（场景分离）状态 ----
// 本窗口是不是「场景分离窗口」：主进程 loadFile 时带了 ?solo=1&scene=<id>
const soloSceneId = (function () {
  try {
    const q = new URLSearchParams(location.search);
    return q.get('solo') ? String(q.get('scene') || '') : '';
  } catch (e) { return ''; }
})();
if (soloSceneId) { try { document.body.classList.add('solo'); } catch (e) { wbWarn(e) } }
let detachedScenes = new Set();  // 已在独立窗口里跑的场景（主窗口据此不再重复渲染一份）
let forceLocalScene = '';        // 用户点了「仍在此显示」的场景（临时解除上面的限制）
let placeholderSceneId = '';     // 当前正显示「占位卡」的场景（那个独立窗口一关就自动恢复真身）

// 「这个场景正在独立窗口里显示」占位卡：给两条出路，避免用户以为界面坏了
function detachedCard(sc) {
  const card = mkEl('div', 'detach-card');
  card.appendChild(mkEl('div', 'detach-card-ico', '⧉'));
  card.appendChild(mkEl('div', 'detach-card-title', (sc && sc.name) || '该场景'));
  card.appendChild(mkEl('div', 'detach-card-sub', '这个场景正在独立窗口里显示（多屏分开看的工作方式）。关掉那个窗口，它就会回到这里。'));
  const row = mkEl('div', 'detach-card-row');
  const b1 = mkEl('button', 'detach-btn primary', '切到那个窗口');
  b1.addEventListener('click', () => { try { window.app.win.openScene(sc.id); } catch (e) { wbWarn(e) } });
  const b2 = mkEl('button', 'detach-btn', '仍在此显示');
  b2.addEventListener('click', () => {
    forceLocalScene = sc.id;
    loadScenario(sc.id, { force: true }).catch(err => bootFail('原地显示场景', err));
  });
  row.appendChild(b1);
  row.appendChild(b2);
  card.appendChild(row);
  return card;
}

let sceneLoadSeq = 0;   // 连点多块标签时只认最后一次（旧的那次在 await 回来后直接作废）

// 已建好的 stage 直接切显示：不读场景 JSON、不重建面板（<10ms 的极热路径）
function hotSwitchTo(stage, name) {
  // 多公司模板：切场景即通知主进程切换到该公司配置（SSH / 服务名 / 同步映射 / 日志来源 / 网址清单）
  try { if (window.app.oa && window.app.oa.setScenario) window.app.oa.setScenario(stage.id); } catch (e) { wbWarn(e) }
  collapsePanelSafely();
  activateStage(stage);
  setStatus('已切换：' + (name || stage.name || stage.id), false);
  return stage;
}

async function loadScenario(id, opts) {
  const force = !!(opts && opts.force);
  if (force) scJsonCache.delete(id);       // ⟳ / 改 json：快照作废，重新读盘
  const t0 = (window.performance && window.performance.now) ? window.performance.now() : Date.now();
  // 1. 缓存命中（非强制）→ 极热路径：只切显示，webview / 草稿 / 滚动位置原样保留
  //    例外："独立窗口占位卡"不能复用（窗口关掉后要换回真身），交给下面按当前窗口状态重建。
  const cached = force ? null : sceneStages.get(id);
  //    该场景若刚被分离出去（事件可能还没到），不能走极热路径，得去下面换成占位卡
  const detachedNow = !soloSceneId && detachedScenes.has(id) && forceLocalScene !== id;
  if (cached && !cached.placeholder && cached.sc && !detachedNow) {
    ++sceneLoadSeq;   // 作废还在路上/还没开始建的旧请求（否则它建完会把用户刚切回来的场景顶掉）
    hotSwitchTo(cached, cached.name);
    trimStages(id);
    sceneLog(id + ' 缓存命中 '
      + Math.round(((window.performance && performance.now()) || Date.now()) - t0) + 'ms（无 IPC）');
    return cached;
  }
  const seq = ++sceneLoadSeq;
  // 场景 JSON 内存快照：壳被淘汰后重新进来不必再读一次盘；⟳ / 改 json 走 force ⇒ 先作废再读
  let sc = scJsonCache.get(id);
  if (!sc) {
    sc = await window.app.getScenario(id);
    if (sc) scJsonCache.set(id, sc);
  }
  if (seq !== sceneLoadSeq) return;        // 期间又切了别的场景 ⇒ 这次结果作废
  if (!sc) return;
  // 2. 场景可自定网格列数（`cols`，默认 4 = styles.css 里 #grid 的列数）。放在前面算，是因为下面"独立窗口占位卡"
  // 那条分支会提前 return —— 列数得跟当前场景一致，不能留着上个场景的（占位卡自己写了 grid-column:1/-1，不受影响）。
  // 兜底：面板坐标要是伸到 cols 之外，隐式列是 auto（按内容宽）不是 1fr ⇒ 比例会整个乱掉
  //（2026-09-20 用户就撞上过：json 用 20 列坐标、渲染器还是旧的，左下被撑到 74%）。所以直接按需要的列数渲染并告警。
  const wantCols = Math.round(Number(sc.cols)) || 4;
  const needCols = (sc.panels || []).reduce(function (m, p) {
    return Math.max(m, (Number(p.col) || 1) + (Number(p.w) || 2) - 1);
  }, 0);
  const gridCols = Math.max(wantCols, needCols);
  if (needCols > wantCols) {
    console.warn('[grid] 场景 ' + sc.id + ' 的面板坐标到第 ' + needCols + ' 列，超过声明的 cols=' + wantCols
      + '（隐式列会按内容宽排、比例全乱）⇒ 已按 ' + gridCols + ' 列渲染。要么把 cols 调到 ' + gridCols + '，要么改面板坐标。');
  }
  // 3. 该场景正在独立窗口里跑 → 这里只放一张"占位卡"（两份定时器 / 两份 AI 界面会互相打架）
  if (!soloSceneId && detachedScenes.has(id) && forceLocalScene !== id) {
    let ph = force ? null : sceneStages.get(id);
    if (ph && !ph.placeholder) { disposeStage(ph); ph = null; }
    if (!ph) {
      // force 重建时旧的占位卡/真身还在 map 里：先回收，别留一份孤儿 DOM 和 guest 进程
      const old = sceneStages.get(id);
      if (old) disposeStage(old);
      collapsePanelSafely();
      ph = createStage(id, sc, gridCols);
      ph.placeholder = true;
      ph.grid.appendChild(detachedCard(sc));
      activateStage(ph);
    } else {
      activateStage(ph);
    }
    placeholderSceneId = id;
    trimStages(id);
    sceneLog(id + ' 占位卡（独立窗口）');
    return ph;
  }
  placeholderSceneId = '';   // 正常渲染 → 不再处于"占位"状态
  // 4. 缓存命中（兜底：stage 没有缓存 sc 时走这里，仍需读一次 JSON）
  if (!force) {
    const hit = sceneStages.get(id);
    if (hit && !hit.placeholder) {
      hotSwitchTo(hit, sc.name);
      trimStages(id);
      sceneLog(id + ' 缓存命中 '
        + Math.round(((window.performance && performance.now()) || Date.now()) - t0) + 'ms');
      return hit;
    }
    if (hit && hit.placeholder) disposeStage(hit);   // 占位卡不能复用（真身要重画）
  }
  // 5. 重建（首次进入 / ⟳ 刷新 / 独立窗口收回）
  try { if (window.app.oa && window.app.oa.setScenario) window.app.oa.setScenario(sc.id); } catch (e) { wbWarn(e) }
  collapsePanelSafely();
  // 状态只报这一次（不再逐块刷「(i/n)」）：骨架挂完就改成「已切换」。
  if (id === currentTab) setStatus('正在加载场景 ' + sc.name + '…', true);
  const stage = await buildStage(id, sc, gridCols);
  if (!stage || !stage.alive) return;
  trimStages(id);
  // 只在它还是"当前显示的场景"时改状态栏：挂载期间用户可能已经切走了
  if (stage.id === activeStageId) setStatus('已切换：' + sc.name, false);
  sceneLog(id + ' 冷启动 ' + Math.round(((window.performance && performance.now()) || Date.now()) - t0)
    + 'ms · ' + ((sc.panels || []).length) + ' 块');
  return stage;
}
// 场景缓存体检 / 调参（2026-12-03）：控制台里跑 __sceneCacheStat() 看壳与 guest 的分布；
// __sceneCacheSet(壳数, guest数) 改上限（写 localStorage，⟳ 或重启整壳后生效）。
window.__sceneCacheStat = function () {
  const rows = [];
  sceneStages.forEach(function (st) {
    rows.push({
      id: st.id,
      active: st.id === activeStageId,
      guests: stageGuestCount(st),
      hibernated: st.el ? Array.prototype.filter.call(st.el.querySelectorAll('.panel'), function (w) {
        return !!w.__hibernated;
      }).length : 0,
      alive: !!st.alive
    });
  });
  return {
    shellMax: SCENE_CACHE_MAX,
    guestMax: SCENE_GUEST_MAX,
    shells: rows.length,
    totalGuests: rows.reduce(function (n, r) { return n + r.guests; }, 0),
    stages: rows
  };
};
window.__sceneCacheSet = function (shellMax, guestMax) {
  try {
    if (shellMax) localStorage.setItem('wb.sceneCacheMax', String(Math.max(1, Math.min(12, Number(shellMax) || 9))));
    if (guestMax) localStorage.setItem('wb.sceneGuestMax', String(Math.max(1, Math.min(6, Number(guestMax) || 3))));
    return { ok: true, note: '已写入本机设置；点 ⟳ 或重启整壳后生效（不改场景数据）' };
  } catch (e) { return { ok: false, err: String((e && e.message) || e) }; }
};
// 外部（renderers.js 里的项目下拉等）改完场景 json 后要整场重建：这里给出唯一入口，
// 免得 renderers.js 去猜本文件的局部函数名。场景 id 省略 = 重建当前标签。
window.APP_RELOAD_SCENE = function (sceneId) {
  const id = sceneId || currentTab;
  if (!id || id === 'harness') return false;
  // 场景 JSON / 项目（公司）配置可能变了：除目标外的缓存场景一律作废，别让旧配置留在后台
  dropCachedStages(id);
  // 非当前场景（暂存在后台）要重建：不能在这里 activate，否则会把用户正在看的场景顶掉。
  // 做法 = 只回收旧的一份（它引用的旧会话/旧分区必须清掉），等用户切过去时自然冷建。
  if (id !== activeStageId) {
    const st = sceneStages.get(id);
    if (st) {
      disposeStage(st);
      sceneLog(id + ' 后台重建：已回收旧 stage，切过去时冷建');
    }
    return true;
  }
  return loadScenario(id, { force: true });
};

// 只重挂一块面板：保留它的格子、展开态和标题栏骨架，清掉旧内容与旧定时器，
// 再调同一渲染器建新内容。用于主会话换人后只刷新 AI 对话面板（2026-11-30）。
function remountPanel(stage, wrap, meta) {
  if (!stage || !stage.alive || !wrap || !meta) return false;
  const body = wrap.querySelector('.panel-body');
  const head = wrap.querySelector('.panel-head');
  if (!body || !head) return false;
  const oldCleanup = wrap.__cleanup;
  if (typeof oldCleanup === 'function') {
    try { oldCleanup(); } catch (e) { wbWarn(e) }
    const ci = stage.cleanups.indexOf(oldCleanup);
    if (ci >= 0) stage.cleanups.splice(ci, 1);
    try { delete wrap.__cleanup; } catch (e) { wbWarn(e) }
  }
  while (body.firstChild) {
    try { body.removeChild(body.firstChild); } catch (e) { wbWarn(e); break; }
  }
  // 渲染器往标题栏挂的右侧动作也清掉；harness / conversations 都挂在 .file-head-acts
  Array.prototype.forEach.call(head.querySelectorAll('.file-head-acts'), function (n) {
    try { n.remove(); } catch (e) { wbWarn(e) }
  });
  const fn = kRender()[meta.type];
  if (typeof fn !== 'function') {
    body.appendChild(mkEl('div', 'stat-sub', '未知面板类型: ' + meta.type));
    return false;
  }
  try {
    const cleanup = fn(body, meta, head);
    if (typeof cleanup === 'function') {
      wrap.__cleanup = cleanup;
      stage.cleanups.push(cleanup);
    }
    return true;
  } catch (err) {
    body.appendChild(mkEl('div', 'stat-sub', '面板渲染失败: ' + (err && err.message || err)));
    return false;
  }
}

// 把磁盘上的新场景 JSON 换回当前舞台的面板 meta：主进程刚完成全局换绑，
// 内存里 panel.meta.sessionId 还是旧值，直接重挂会拿旧分区建 webview。
function syncStageMeta(stage, sc) {
  if (!stage || !sc) return;
  const byId = Object.create(null);
  (sc.panels || []).forEach(function (p) {
    if (!p || !p.id) return;
    p.scenario = sc.id;
    byId[p.id] = p;
  });
  Array.prototype.forEach.call(stage.grid.querySelectorAll('.panel'), function (w) {
    const old = w.__meta;
    if (old && byId[old.id]) w.__meta = byId[old.id];
  });
  stage.sc = sc;
  stage.name = sc.name || stage.name;
}

// 刷新兜底：局部重挂失败或读不到新场景时，退回整场重建；Promise 失败也留痕
function safeFullSceneRebuild(stage) {
  if (!stage || !stage.id) return;
  try {
    const done = window.APP_RELOAD_SCENE(stage.id);
    if (done && typeof done.catch === 'function') {
      done.catch(function (err) {
        sceneLog(stage.id + ' 整场重建失败：' + ((err && err.message) || err));
      });
    }
  } catch (err) { wbWarn(err) }
}

// 主会话换人后的轻量刷新：只重挂当前场景的 AI 对话面板（harness / conversations）。
// 其它场景的缓存直接作废，等用户切过去时按新 sessionId 冷建 —— 不在这里把整台工作台重画。
window.APP_REFRESH_HARNESS = function () {
  // 1. 后台缓存场景只回收，不重建
  Array.from(sceneStages.keys()).forEach(function (id) {
    if (id === activeStageId) return;
    const st = sceneStages.get(id);
    if (st) {
      sceneLog('缓存作废 ' + id);
      disposeStage(st);
    }
  });
  const stage = activeStageId ? sceneStages.get(activeStageId) : null;
  if (!stage || stage.placeholder) return false;
  if (!window.app || typeof window.app.getScenario !== 'function') return false;
  // 2. 先重读场景 JSON：全局换绑刚改过 sessionId，内存里的 meta 还是旧值
  Promise.resolve(window.app.getScenario(stage.id)).then(function (sc) {
    if (!stage.alive || !sc) {
      sceneLog(activeStageId + ' 重读场景失败，回退整场重建');
      safeFullSceneRebuild(stage);
      return;
    }
    syncStageMeta(stage, sc);
    // 3. 当前场景只挑 AI 对话面板重挂；对话列表也一起，当前对话高亮要跟着换
    const targets = [];
    Array.prototype.forEach.call(stage.grid.querySelectorAll('.panel'), function (w) {
      const meta = w.__meta;
      if (!meta) return;
      if (meta.type === 'harness' || meta.type === 'conversations') targets.push({ wrap: w, meta: meta });
    });
    if (!targets.length) { sceneLog(activeStageId + ' 没有 AI 对话面板可刷'); return; }
    // 4. 分帧重挂，避免一次重建多块 webview 卡住界面
    let i = 0;
    const step = function () {
      if (!stage.alive) return;
      const item = targets[i++];
      if (!item) { sceneLog(activeStageId + ' AI 面板重挂完成 · ' + targets.length + ' 块'); return; }
      remountPanel(stage, item.wrap, item.meta);
      setTimeout(step, 0);
    };
    step();
  }).catch(function (err) {
    sceneLog(activeStageId + ' 重挂 AI 面板失败：' + ((err && err.message) || err) + '，回退整场重建');
    safeFullSceneRebuild(stage);
  });
  return true;
};

// 渲染层兜底：任何一步失败都在界面上留痕，不出现"窗口开了但空白、还不知道为啥"
function bootFail(where, err) {
  const msg = where + '：' + ((err && (err.message || err)) || '未知错误');
  try { console.error('[init] ' + msg); } catch (e) { wbWarn(e) }
  try {
    let box = document.getElementById('init-error');
    if (!box) {
      box = mkEl('div', 'init-error');
      box.id = 'init-error';
      document.body.appendChild(box);
    }
    box.textContent = '⚠ 界面初始化部分失败 → ' + msg + '（按 F12 看控制台；完整日志见 server.log）';
  } catch (e) { wbWarn(e) }
}
// 包一层：单步失败不影响其它步骤
function safeStep(where, fn) {
  try { return fn(); } catch (err) { bootFail(where, err); return null; }
}

async function init() {
  // 桥接自检：preload.js 出错时 window.app 会不存在，此时给出明确原因而不是空白窗口
  if (!window.app) {
    try {
      document.body.innerHTML = '<div class="init-error" style="padding:16px;font-size:13px;line-height:1.8">' +
        '⚠ 界面桥接（preload.js）未加载，界面无法初始化。<br>' +
        '常见原因：preload.js 语法错误 / 被 CSP 拦截 / Electron 启动参数异常。<br>' +
        '处理：查看 server.log，或从 data\\backups 恢复上一版源码后重启。' +
        '</div>';
    } catch (e) { wbWarn(e) }
    return;
  }
  safeStep('标题栏', () => initTitlebar());
  safeStep('外观', () => initTheme());      // 深色 / 浅色 / 跟随系统
  safeStep('余额', () => initBalance());    // DeepSeek 平台余额
  safeStep('加载页', () => initBoot());     // 引擎启动进度条 + 失败重试
  // 引擎就绪 → 自动加载主界面（不等用户点标签）；webview 加载完成 → 收起加载页
  safeStep('引擎就绪监听', () => { if (window.app.onHarnessReady) window.app.onHarnessReady(() => { loadHarness(); }); });
  safeStep('webview 加载监听', () => {
    webview.addEventListener('did-finish-load', () => {
      // 文档加载完 ≠ 界面可用：Harness 是 SPA，继续等它渲染出真实 UI 再收起加载页
      setStatus('界面渲染中…', true);
      watchHarnessReady();
    });
  });

  // 读取场景列表：失败也要让界面活着（至少能看到标签栏与错误提示）
  let list = [];
  try {
    list = await window.app.listScenarios();
  } catch (err) {
    bootFail('读取场景列表', err);
  }
  if (!Array.isArray(list)) list = [];

  // ── 场景分离窗口（多屏工作）：只画一个场景 ──
  // 不建场景标签栏，也不加载场景 0 的对话界面（省下一整份引擎界面）：
  // 先显示启动加载页（带进度条），引擎就绪后再渲染这个场景 —— 早了 AI 面板会拿到没 token 的地址。
  if (soloSceneId) {
    const hit = list.filter(s => s.id === soloSceneId)[0];
    const winTitle = ((hit && hit.name) || soloSceneId) + ' · 胡闹的工作台';
    try { document.title = winTitle; } catch (e) { wbWarn(e) }
    const brand = document.querySelector('.brand-name');
    if (brand) brand.textContent = winTitle;
    let entered = false;
    const enterSolo = async () => {
      if (entered) return;
      entered = true;
      try { if (window.__bootFinish) window.__bootFinish(); } catch (e) { wbWarn(e) }
      showView('scenario');
      try { await loadScenario(soloSceneId); } catch (err) { bootFail('加载分离场景', err); }
    };
    // 「⟳ 立即进入」在分离窗口里 = 直接进这个场景（capture 阶段拦下，别去加载场景 0）
    const rb = document.getElementById('boot-refresh');
    if (rb) rb.addEventListener('click', (ev) => { ev.stopImmediatePropagation(); enterSolo(); }, true);
    safeStep('分离窗口就绪监听', () => {
      if (window.app.onHarnessReady) window.app.onHarnessReady(() => { enterSolo(); });
      // 同一个「token 晚到」问题：分离窗口也先等 token；只有「引擎已就绪但 token 没到」才报错
      waitHarnessReady().then((ok) => {
        if (ok) { enterSolo(); return; }
        bootStageNow().then((st) => {
          if (st !== 'ready' || !window.__bootPaint) return;
          window.__bootPaint({
            stage: 'error', pct: 100, text: '引擎已就绪，但取不到 token',
            detail: '已等 ' + Math.round(HARNESS_READY_WAIT_MS / 1000) + ' 秒仍没等到 · 可点「重试」或看 server.log'
          });
        }).catch(() => { /* ignore */ });
      }).catch(() => { /* ignore */ });
    });
    showView('harness');   // 先显示启动加载页，就绪后自动切到场景
    return;
  }

  // 场景图标映射（按场景 id）—— 支持图片路径（.png）或 emoji
  // 自我复盘：环形箭头（复盘/回顾）+ 文档页（同样内联 SVG；renderers.js 的 SCENARIO_ICONS 里有同一份）
  const REVIEW_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 0 16 16" fill="none">' +
    '<path d="M13.1 8A5.1 5.1 0 1 1 11.4 4.1" stroke="#8fb4ff" stroke-width="1.5" stroke-linecap="round"/>' +
    '<path d="M13.5 2.2v3h-3" stroke="#8fb4ff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<rect x="5.6" y="5.9" width="4.8" height="6.2" rx="1" fill="#8fb4ff" opacity=".85"/>' +
    '<rect x="6.9" y="7.6" width="2.2" height=".9" rx=".45" fill="#0b1220" opacity=".5"/>' +
    '<rect x="6.9" y="9.4" width="2.2" height=".9" rx=".45" fill="#0b1220" opacity=".5"/></svg>';
  // 本地电脑（原名电脑清理，2026-10-06）：用量环 —— 与 renderers.js 的 SCENARIO_ICONS['pc-cleanup'] 同一份，两边保持一致
  const CLEAN_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 0 16 16" fill="none" aria-hidden="true">'
    + '<circle cx="8" cy="8" r="5.4" stroke="#8fb4ff" stroke-width="1.7" opacity=".35"/>'
    + '<path d="M8 2.6a5.4 5.4 0 0 1 5.2 4" stroke="#f0a35e" stroke-width="1.7" stroke-linecap="round"/>'
    + '<circle cx="8" cy="8" r="1.7" fill="#8fb4ff"/></svg>';
  // 程序开发（code-dev，2026-10-22 新增）：代码尖括号 + 斜杠，17px 下最好认（与 renderers.js 同一份）。
  const CODE_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
    '<path d="M5.2 4.1 2 8l3.2 3.9" stroke="#8fb4ff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<path d="M10.8 4.1 14 8l-3.2 3.9" stroke="#8fb4ff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<path d="M9.2 2.8 6.8 13.2" stroke="#f0a35e" stroke-width="1.5" stroke-linecap="round"/></svg>';
  // 记忆（memory，2026-10-26）：迷你神经元网（6 蓝节点 + 1 琥珀核心 + 连线）—— 与 renderers.js 的 SCENARIO_ICONS['memory'] 同一份。
  const NEURON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.7 4.5 8 2.9l4.4 1.7M3 8.4l.7-3.9M8 2.9l.4 5.2M12.4 4.6 8.4 8.1M8.4 8.1l3.8 3.4M8.4 8.1l-3.8 4.1M3 8.4l5.4-.3" stroke="#8fb4ff" stroke-width=".85" stroke-linecap="round" opacity=".6"/><circle cx="3.7" cy="4.5" r="1.45" fill="#8fb4ff"/><circle cx="8" cy="2.9" r="1.15" fill="#8fb4ff" opacity=".85"/><circle cx="12.4" cy="4.6" r="1.25" fill="#8fb4ff"/><circle cx="3" cy="8.4" r="1.05" fill="#8fb4ff" opacity=".8"/><circle cx="8.4" cy="8.1" r="1.85" fill="#f0a35e"/><circle cx="12.2" cy="11.5" r="1.15" fill="#8fb4ff" opacity=".85"/><circle cx="4.6" cy="12.2" r="1.05" fill="#8fb4ff" opacity=".8"/></svg>';
  const ICONS = {
    'life': 'assets/bilibili-icon.png',   // 2026-10-19 宿主新建「B站」场景（官方 favicon.svg）
    'harness': 'assets/deepseek-whale.png',
    // 胡闹的大肥鱼（pet，2026-11-27）：她本人的 Q 版立绘图标（**白底方形** PNG，assets/pet-icon.png）。
    // 这里写成整段 <img> 而不是光路径 —— 为的是和 renderers.js 的 SCENARIO_ICONS['pet'] **逐字一致**
    //   （两边一致 ⟳ 才不会互相覆写，也是首屏不闪 🧩 的原因）。
    // ⚠ 不加 tab-ico-svg 类：那是给"透明线图标"去掉方底描边用的；这枚要的就是方底 + 圆角 + 描边环
    //   （B站图标同一形态，圆角与环由 .tab-ico-img 给）。原图白蕾丝/白肚皮与白底同色、蕾丝上缘无线，
    //   抠成透明会在深色标签栏上"白色变深色"，所以保留白底。
    'pet': '<img class="tab-ico-img" src="assets/pet-icon.png" width="17" height="17" alt="">',
    'self-review': 'data:image/svg+xml;utf8,' + encodeURIComponent(REVIEW_SVG),  // 自我复盘（环形箭头 + 文档）
    'code-dev': 'data:image/svg+xml;utf8,' + encodeURIComponent(CODE_SVG),
    'pc-cleanup': 'data:image/svg+xml;utf8,' + encodeURIComponent(CLEAN_SVG),   // 本地电脑（用量环）
    'memory': 'data:image/svg+xml;utf8,' + encodeURIComponent(NEURON_SVG)  // 命令（记忆神经元）
  };

  // 场景图标取哪一份（2026-11-13）：**图标登记表优先**（renderer\scene-icons.js，只在那一处登记，
  // 库图标在 renderer\assets\icons\）⇒ 这张 ICONS 只留"官方 logo 图片"这类，不用再加新场景。
  // 都没登记才退回 🧩（两个场景会顶同一枚，就是这次的毛病，别再让它发生）。
  const iconFor = (id) => {
    try {
      const lib = window.WB_SCENE_ICONS;
      const h = (lib && lib.markupOf) ? lib.markupOf(id) : '';
      if (h) return h;
    } catch (e) { wbWarn(e) }
    return ICONS[id] || '🧩';
  };

  // 「⧉ 在新窗口打开」：标签右侧的小按钮（场景分离 → 一屏一个场景）
  const attachDetachBtn = (tab, id) => {
    const b = mkEl('span', 'tab-detach', '⧉');
    b.title = '在新窗口打开（多屏分开看）';
    b.addEventListener('click', (ev) => {
      ev.stopPropagation();   // 别顺带切换标签
      ev.preventDefault();
      try { window.app.win.openScene(id); } catch (e) { wbWarn(e) }
    });
    tab.appendChild(b);
  };
  const makeTab = (id, name, icon, active, draggable) => {
    const t = mkEl('button', 'tab' + (active ? ' active' : ''));
    // ⚠ 这里**不再**设 HTML5 的 t.draggable：拖拽换位改成"指针事件 + 占位格"（renderers.js 的
    //   initScenarioTabBar），HTML5 DnD 会和它抢事件、幽灵图也丑。data-movable 只用来给光标样式。
    if (draggable) t.dataset.movable = '1';
    const ico = mkEl('span', 'tab-ico');
    if (typeof icon === 'string' && icon.charAt(0) === '<') {
      // 图标库给的整段标记（<img class="tab-ico-img tab-ico-svg" src="assets/icons/xxx.svg">）
      ico.innerHTML = icon;
    } else if (typeof icon === 'string' && (/\.(png|ico)$/i.test(icon) || icon.startsWith('data:image/svg+xml'))) {
      const img = document.createElement('img');
      img.className = 'tab-ico-img';
      img.src = icon;
      img.alt = '';
      ico.appendChild(img);
    } else {
      ico.textContent = icon;
    }
    const label = mkEl('span', 'tab-label', name);
    t.appendChild(ico);
    t.appendChild(label);
    if (draggable) attachDetachBtn(t, id);   // 场景 0（Harness）常驻主窗口，不给分离按钮
    return t;
  };

  // 已在独立窗口里的场景 → 标签加个标记（一眼看出来它不在这儿跑）
  const decorateDetachedTabs = () => {
    tabsNav.querySelectorAll('.tab').forEach(t => {
      const id = t.dataset.scId;
      const on = !!id && detachedScenes.has(id);
      t.classList.toggle('detached', on);
      const b = t.querySelector('.tab-detach');
      if (b) b.title = on ? '已在独立窗口显示（点标签切到那个窗口）' : '在新窗口打开（多屏分开看）';
    });
  };

  // 2026-10-20（宿主：顶栏 ⋯ 里要能直达工具场景）—— 给外部（topbar-status.js）一个切场景的小入口：
  //   按 data-sc-id 找标签点一下（走的就是用户点标签那条路，不改任何状态机）。
  window.__dshGoScene = function (id) {
    try {
      var nav = document.getElementById('scenario-tabs');
      var t = nav && nav.querySelector('.tab[data-sc-id="' + String(id).replace(/["\\]/g, '') + '"]');
      if (!t) return false;
      t.click();
      return true;
    } catch (e) { return false; }
  };

  // 场景标签拖拽排序：已改为**指针拖拽 + 占位格 FLIP 动画**，实现在热更新层的
  // renderers.js → initScenarioTabBar()（顺手修掉"拖标签会误切场景"和"拖完重启复位"）。
  // 顺序的唯一权威在主进程：data\scene-tab-order.json（listScenarios() 直接按它返回），
  // 这里只提供 persist 回调把新顺序报上去。老的 HTML5 DnD + localStorage 实现已删除。

  // 场景 0：Harness（默认初始界面，固定最前不可拖）
  const tab0 = makeTab('harness', 'DSH 引擎', iconFor('harness'), true, false);
  tab0.dataset.scId = 'harness';
  tab0.addEventListener('click', () => {
    tabsNav.querySelectorAll('.tab').forEach(x => x.classList.remove('active'));
    tab0.classList.add('active');
    currentTab = 'harness';
    showView('harness');
    loadHarness();
  });
  tabsNav.appendChild(tab0);
  currentTab = 'harness';

  // 场景 1..N：本地场景。**顺序由主进程决定**（listScenarios() 已按 data\scene-tab-order.json 排好，
  // 标了 "first": true 的固定最前）⇒ 这里不再自己排一遍，避免两份顺序打架（原来那份在 localStorage 里）。
  const finalList = list;

  finalList.map(s => {
    const t = makeTab(s.id, s.name, iconFor(s.id), false, true);
    t.dataset.scId = s.id;
    t.addEventListener('click', () => {
      tabsNav.querySelectorAll('.tab').forEach(x => x.classList.remove('active'));
      t.classList.add('active');
      const same = (currentTab === s.id);
      currentTab = s.id;
      showView('scenario');
      // 已在独立窗口里跑 → 顺手把那个窗口拉到前台（本窗口显示占位卡，不重复渲染一份）
      if (detachedScenes.has(s.id) && forceLocalScene !== s.id) {
        try { window.app.win.openScene(s.id); } catch (e) { wbWarn(e) }
      }
      // 同一场景已经建好（尤其刚从引擎视图切回来）→ 只恢复显示，不重建（2026-11-18）
      if (same && sceneStages.has(s.id)) { resumeActiveStage(); return; }
      loadScenario(s.id);
    });
    // 悬停预热：多半悬停就是要切过去，提前把休眠的 AI 窗口叫醒（见 schedulePrewarm）
    t.addEventListener('mouseenter', function () { schedulePrewarm(s.id); });
    // 右键标签 = 在新窗口打开（与标签上的 ⧉ 等价）
    t.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      try { window.app.win.openScene(s.id); } catch (e) { wbWarn(e) }
    });
    tabsNav.appendChild(t);
    return t;
  });

  // 标签栏交互（拖拽换位 + 未激活标签收成图标）交给热更新层：交互逻辑放 renderers.js ⇒ 以后调手感点 ⟳ 即可。
  safeStep('标签栏交互', () => {
    const u = kUtils();
    if (!u || !u.initScenarioTabBar) return;
    const pinnedIds = finalList.filter(s => s.first).map(s => s.id);
    // 新顺序报给主进程（唯一权威）。老壳没有这个通道 ⇒ 退回 localStorage，绝不"报了没人接"。
    const persist = (ids) => {
      try {
        if (window.app.setSceneOrder) window.app.setSceneOrder(ids);
        else localStorage.setItem('scenarioTabOrder', JSON.stringify(ids));
      } catch (e) { wbWarn(e) }
    };
    // 迁移：老版本把顺序存在 localStorage，主进程还没有存档文件时搬一次过去（之后就只认主进程）
    Promise.resolve()
      .then(() => {
        const ls = JSON.parse(localStorage.getItem('scenarioTabOrder') || '[]');
        if (!Array.isArray(ls) || !ls.length || !window.app.getSceneOrder) return null;
        return Promise.resolve(window.app.getSceneOrder()).then((r) => {
          const saved = !!(r && r.saved);
          if (!saved) persist(ls);
        });
      })
      .catch(() => { /* ignore */ });
    u.initScenarioTabBar({ nav: tabsNav, persist, pinnedIds });
  });

  // 分离窗口开/关 → 更新标签标记；当前正显示的场景被分离走 → 立刻换成占位卡
  safeStep('多窗口状态', () => {
    if (window.app.win && window.app.win.onChanged) {
      window.app.win.onChanged((v) => {
        const ids = (v && Array.isArray(v.detached)) ? v.detached : [];
        detachedScenes = new Set(ids);
        decorateDetachedTabs();
        // 场景被分离到独立窗口 → 主窗口这份不再需要（别让同一个场景跑两份定时器/webview）
        detachedScenes.forEach(function (id) {
          if (id === forceLocalScene) return;   // 用户点过「仍在此显示」→ 本窗口这份还要用
          const st = sceneStages.get(id);
          if (st && !st.placeholder) disposeStage(st);
        });
        if (currentTab && currentTab !== 'harness' && detachedScenes.has(currentTab) && forceLocalScene !== currentTab) {
          loadScenario(currentTab).catch(() => { /* ignore */ });
        } else if (placeholderSceneId && placeholderSceneId === currentTab && !detachedScenes.has(placeholderSceneId)) {
          // 那个独立窗口关掉了 → 立刻把场景收回来原地显示（不用再点一次标签）
          loadScenario(currentTab).catch(() => { /* ignore */ });
        }
      });
    }
    if (window.app.win && window.app.win.scenes) {
      Promise.resolve(window.app.win.scenes()).then(ids => {
        detachedScenes = new Set(Array.isArray(ids) ? ids : []);
        decorateDetachedTabs();
      }).catch(() => { /* ignore */ });
    }
  });

  // 初始显示 Harness
  showView('harness');
  // 起一次就把缓存口径记在日志里：排查"切场景慢"时先看这一行对不对
  sceneLog('场景缓存 壳≤' + SCENE_CACHE_MAX + ' · AI窗口≤' + SCENE_GUEST_MAX + ' · 拆guest按空闲分片（宽限30s）');
  try {
    await loadHarness();
  } catch (err) {
    bootFail('加载引擎界面', err);
  }
}

// 顶层调用兜底：init 抛错也要在界面上留痕（否则表现为空白窗口）
