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
  // ⚠ 2026-11-27 起样式拆成 21 份（styles.css + styles-<组>.css）：只刷 styles.css 会让分区里的改动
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
const THEME_KEY = 'guiTheme.v2';
const THEME_MIGRATE_KEY = 'guiTheme.v2.migrated';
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
const HARNESS_READY_WAIT_MS = 10000;    // 引擎已报就绪后，最多再等 token 10s
const HARNESS_READY_RETRY_MS = 400;     // 重试间隔（每轮主进程内部先等 3s，所以实际节奏更慢）
let harnessLoadSeq = 0;                 // 初始化 / harness:ready 事件 / 点标签 都会调，只认最新那一次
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
let harnessWatchTimer = null;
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

// ---------- 抽屉面板（2026-11-24）----------
// 场景 json 里带 "drawer": "left|right|top|modal|swap" 的面板**不走常驻网格排布**：
//   left/right = 侧抽屉（贴左 / 贴右）；top/bottom = 顶部 / 底部抽屉（整宽、从上下边界滑入，高度用 json 的 height）；
//   modal = 居中弹窗（带遮罩，点遮罩空白 / ✕ / Esc 关闭）；
//   swap = 占住 `swap` 指定面板的网格位（打开时把原面板藏起来，关掉还原；不浮层，见 code-dev 右侧功能条）。
//   为什么：低频入口不该占常驻网格位（宿主 2026-11-24 原话：「不作为常驻面板，作为可打开可收起的面板」）。
//   现在 `cd-search`（全局搜索）用 modal；`cd-req`（需求记录）用 left 左侧抽屉；`mem-ledger`（记忆台账）用 top（2026-12-04 宿主：条目与代谢合成一个顶部抽屉）；swap 目前无人使用，但代码保留（后续要「同格两视图」时直接写 `drawer: "swap"` + `swap: "<原面板id>"`）。
// 入口：`drawerLauncher` 指定面板标题栏上的文字按钮（找不到就退到场景右上角一颗胶囊，不做黑盒）；
// 关闭：再点入口 / 抽屉自己的 ✕ / Esc。
// 内容：首次打开才渲染（AI webview 不预热）；关掉只隐藏不销毁，场景重建时随 stage.cleanups 回收。
// 普通抽屉先把内容挂好再滑入（隐藏态也有真实宽高，DOM 构建不占动画帧）；swap 收起时 display:none，
// 必须先 paint 成 flex 再挂，否则量不到尺寸（2026-12-04 卡顿修复时分的两支）。
function mountDrawerPanels(stage, items) {
  if (!items || !items.length) return;
  const renderers = kRender();
  const states = [];
  const openStack = [];   // 打开顺序（后开的压在上面；Esc 只收最上层）

  function paint(s) {
    s.wrap.classList.toggle('is-open', s.open);
    if (s.layer) s.layer.classList.toggle('is-open', s.open);
    // swap 模式：不浮在场景上，而是占住原面板的网格位；打开时把原面板藏起来，关掉再还原。
    if (s.base) s.base.style.display = s.open ? 'none' : '';
    // 拉耳只在顶部 / 底部抽屉上有（见 items.forEach 里的挂法），状态与入口按钮同步
    if (s.grab) {
      const label = (s.open ? '收起' : '展开') + (s.meta.title || s.meta.id);
      s.grab.setAttribute('aria-expanded', s.open ? 'true' : 'false');
      s.grab.setAttribute('aria-label', label);
      s.grab.title = label + '（Esc 也行）';
    }
    if (!s.btn) return;
    s.btn.classList.toggle('is-on', s.open);
    s.btn.setAttribute('aria-expanded', s.open ? 'true' : 'false');
    s.btn.title = (s.open ? '收起' : '打开') + '「' + (s.meta.title || s.meta.id) + '」'
      + (s.meta.sub ? '：' + s.meta.sub : '')
      + (s.meta.shortcut ? '（' + s.meta.shortcut + '）' : '');
  }
  // 抽屉打开后把光标放进指定控件（搜索框 / 输入框）；没找到就什么都不做
  function focusIn(s) {
    try {
      const f = s.wrap.querySelector('[data-drawer-autofocus]');
      if (f && typeof f.focus === 'function') f.focus();
    } catch (e) { wbWarn(e); }
  }
  // 打开完成后统一聚焦；抽屉内容第二次及以后打开才补发 drawer-open
  // （首次挂载的渲染器自己在初始化时就会拉数据，再来一发等于同一份数据读两遍）
  function notifyOpen(s, first) {
    if (!first) {
      try { s.wrap.dispatchEvent(new CustomEvent('drawer-open', { detail: { id: s.meta.id } })); } catch (e) { wbWarn(e); }
    }
    setTimeout(function () { if (s.open) focusIn(s); }, 0);
  }
  // 快捷键解析：只支持 Ctrl/Cmd + Shift + Alt + 单键 这种简单组合，够用即可
  function shortcutHit(e, spec) {
    const parts = String(spec || '').toLowerCase().split('+').map(function (x) { return x.trim(); }).filter(Boolean);
    if (!parts.length) return false;
    const key = parts[parts.length - 1];
    const wantCtrl = parts.indexOf('ctrl') >= 0 || parts.indexOf('cmd') >= 0 || parts.indexOf('meta') >= 0;
    const wantShift = parts.indexOf('shift') >= 0;
    const wantAlt = parts.indexOf('alt') >= 0;
    const hasCtrl = !!(e.ctrlKey || e.metaKey);
    return hasCtrl === wantCtrl && !!e.shiftKey === wantShift && !!e.altKey === wantAlt
      && String(e.key || '').toLowerCase() === key;
  }
  function renderNow(s) {
    if (s.rendered) return;
    s.rendered = true;
    const m = s.meta;
    const fn = renderers[m.type];
    if (!fn) s.frame.body.appendChild(mkEl('div', 'stat-sub', '未知面板类型: ' + m.type));
    else {
      try {
        const cleanup = fn(s.frame.body, m, s.frame.head);
        if (typeof cleanup === 'function') stage.cleanups.push(cleanup);
      } catch (err) {
        s.frame.body.appendChild(mkEl('div', 'stat-sub', '面板渲染失败: ' + err.message));
      }
    }
    // 收起按钮等渲染器把自己的按钮挂完再放，免得被挤到中间
    const close = mkEl('button', 'panel-drawer-close', '✕');
    close.title = s.meta.drawer === 'modal' ? '关闭（Esc 也行）' : '收起（Esc 也行）';
    close.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      setOpen(m.id, false);
    });
    (function () {
      const U = window.APP_RENDER_UTILS;
      if (U && U.wireHeadNoDrag) U.wireHeadNoDrag(close);
    })();
    (s.frame.head.querySelector('.file-head-acts') || s.frame.head).appendChild(close);
    if (s.open) focusIn(s);
  }
  // 抽屉开合的两个卡顿来源（2026-12-04 用户实报"动画不太流畅、有点卡顿感"）：
  //   ① 大面板第一次滑入时才被 Chromium 升成合成层，整块内容 + --sh-3 投影先重画一遍 ⇒ 起步"卡一下"；
  //   ② 首次打开的抽屉原来在 rAF 里挂内容，DOM 构建 / 换行和第一帧动画撞在同一帧 ⇒ 滑到一半突然顿一下。
  // 做法：开合前先挂 is-anim（will-change: transform）并强制一次样式落地，让层在动画前就位；
  //   首次打开的内容也改成同步挂好（面板此刻已有真实宽高，隐藏态也能量尺寸），下一帧只做合成。
  const ANIM_MS = 420;
  function armAnim(s) {
    if (s.meta.drawer === 'swap') return;   // swap 不浮层、没有位移动画
    try {
      s.wrap.classList.add('is-anim');
      void s.wrap.offsetWidth;   // 强制样式 / 布局落地，别等动画第一帧才建层
    } catch (e) { wbWarn(e); }
    if (s.animTimer) { clearTimeout(s.animTimer); s.animTimer = 0; }
    // 打开期间一直保留合成层：等收起时再加 will-change 等于关闭第一帧才升层，
    // 整块重新栅格化，收起照样会顿一下。收起动画走完再把层摘掉。
    if (!s.open) {
      s.animTimer = setTimeout(function () {
        s.animTimer = 0;
        try { s.wrap.classList.remove('is-anim'); } catch (e) { wbWarn(e); }
      }, ANIM_MS);
    }
  }
  function setOpen(id, on) {
    const s = states.filter(function (x) { return x.meta.id === id; })[0];
    if (!s) return;
    on = !!on;
    if (on) {
      // 一次只开一个抽屉 / 弹窗：同时开两块会把预览区盖成两层
      states.forEach(function (x) {
        if (x === s) return;
        if (x.open) { x.open = false; armAnim(x); paint(x); }
        const i = openStack.indexOf(x);
        if (i >= 0) openStack.splice(i, 1);   // 被自动关掉的也要从栈里摘掉，否则 Esc 会去关一个已经关着的面板
      });
    }
    s.open = on;
    const at = openStack.indexOf(s);
    if (at >= 0) openStack.splice(at, 1);
    if (on) openStack.push(s);
    try {
      document.dispatchEvent(new CustomEvent('kun-drawer-change', {
        detail: { id: s.meta.id, open: s.open, swap: s.meta.drawer === 'swap' }
      }));
    } catch (e) { wbWarn(e); }
    if (on) {
      const isSwap = s.meta.drawer === 'swap';
      const firstOpen = !s.rendered;   // 首次挂载：渲染器自己会拉数据，不再补发 drawer-open
      // 首次打开：普通抽屉隐藏态也有真实宽高，先挂内容再滑入（DOM 构建与首帧动画分开）；
      // swap 收起时是 display:none，量不到尺寸 ⇒ 必须先 paint 成 flex 再挂。
      if (!s.rendered) {
        if (isSwap) {
          paint(s);
          try { renderNow(s); } catch (e) { wbWarn(e); }
        } else {
          try { renderNow(s); } catch (e) { wbWarn(e); }
        }
      }
      if (isSwap) {
        paint(s);
        notifyOpen(s, firstOpen);
      } else {
        armAnim(s);   // 内含一次强制布局：内容尺寸 / 换行在滑入前就算完，且 will-change 先升层
        nextPaint().then(function () {
          if (!s.open) return;   // 这一帧里又被关掉 / 被别的抽屉顶掉，就不再打开
          paint(s);
          notifyOpen(s, firstOpen);
        });
      }
    } else {
      armAnim(s);
      paint(s);
    }
  }

  // 拉耳里的箭头用 SVG 画：文字 glyph（⌃ / ⌄）在不同系统上胖瘦、基线都不一样，会把水滴撑歪
  function grabIcon(side) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 8');
    svg.setAttribute('class', 'panel-drawer-grab-i');
    svg.setAttribute('aria-hidden', 'true');
    const pl = document.createElementNS(NS, 'polyline');
    // 顶部抽屉：箭头朝上（收起方向）；底部抽屉：朝下
    pl.setAttribute('points', side === 'top' ? '2,7 8,2 14,7' : '2,1 8,6 14,1');
    pl.setAttribute('fill', 'none');
    pl.setAttribute('stroke', 'currentColor');
    pl.setAttribute('stroke-width', '1.8');
    pl.setAttribute('stroke-linecap', 'round');
    pl.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(pl);
    return svg;
  }

  items.forEach(function (it) {
    const m = it.meta;
    const wrap = it.frame.wrap;
    const modal = m.drawer === 'modal';
    const swap = m.drawer === 'swap';
    // 抽屉方向：top 必须显式认出来，否则会落到默认 right（顶部抽屉就变成右侧抽屉）
    const side = modal ? 'modal' : (m.drawer === 'left' ? 'left' : (m.drawer === 'top' ? 'top' : (m.drawer === 'bottom' ? 'bottom' : (swap ? 'swap' : 'right'))));
    wrap.id = 'drawer-' + (m.id || states.length);
    wrap.classList.add('panel-drawer');
    wrap.dataset.drawerSide = side;
    // swap 抽屉占原面板的网格位，不是浮层；普通抽屉 / 弹窗清掉网格坐标。
    if (swap) {
      wrap.style.gridColumn = (m.col || 1) + ' / span ' + (m.w || 1);
      wrap.style.gridRow = (m.row || 1) + ' / span ' + (m.h || 1);
    } else {
      wrap.style.gridColumn = '';
      wrap.style.gridRow = '';
    }
    if (modal) {
      wrap.setAttribute('role', 'dialog');
      wrap.setAttribute('aria-modal', 'true');
      wrap.setAttribute('aria-label', m.title || '弹窗');
    }
    // 侧抽屉用 width（--drawer-w），顶部 / 底部抽屉用 height（--drawer-h）；swap 不浮层，两者都不设
    if (!swap && (side === 'top' || side === 'bottom')) {
      if (Number(m.height) > 0) wrap.style.setProperty('--drawer-h', Math.round(Number(m.height)) + 'px');
    } else if (!swap && Number(m.width) > 0) {
      wrap.style.setProperty('--drawer-w', Math.round(Number(m.width)) + 'px');
    }
    // 弹窗：单独一层遮罩（只在本场景范围内），点遮罩空白处关闭；侧抽屉仍直接贴在场景上
    let layer = null;
    if (modal) {
      layer = mkEl('div', 'panel-drawer-layer');
      stage.el.appendChild(layer);
      layer.appendChild(wrap);
    } else if (swap) {
      stage.grid.appendChild(wrap);
    } else {
      stage.el.appendChild(wrap);
    }
    // swap 的原面板：打开抽屉时藏起来，避免和 AI·项目叠在同一格
    let base = null;
    if (swap && m.swap) {
      try {
        base = stage.grid.querySelector('.panel[data-panel-id="' + String(m.swap).replace(/"/g, '\\"') + '"]');
      } catch (e) { wbWarn(e); base = null; }
    }
    const s = { meta: m, frame: it.frame, wrap: wrap, layer: layer, base: base, open: false, rendered: false, btn: null, grab: null };
    states.push(s);
    // 拉耳（2026-12-04）：顶部 / 底部抽屉在朝向内容那条边的中点挂一枚水滴把手，暗示「这块能拉」，
    // 点它收起（展开入口仍是标题栏那颗按钮）。左右抽屉没有这条横边、弹窗 / swap 不浮层，都不挂。
    if (side === 'top' || side === 'bottom') {
      const grab = mkEl('button', 'panel-drawer-grab');
      grab.type = 'button';
      grab.setAttribute('aria-controls', wrap.id);
      grab.setAttribute('aria-label', '收起' + (m.title || '面板'));
      grab.appendChild(grabIcon(side));
      grab.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        setOpen(m.id, false);
      });
      (function () {
        const U = window.APP_RENDER_UTILS;
        if (U && U.wireHeadNoDrag) U.wireHeadNoDrag(grab);
      })();
      wrap.appendChild(grab);
      s.grab = grab;
    }
    if (layer) {
      layer.addEventListener('click', function (ev) {
        if (ev.target === layer) { ev.preventDefault(); setOpen(m.id, false); }
      });
    }

    // 入口按钮：优先挂到 drawerLauncher 指定面板的标题栏，并排在最左（按钮组里好找）。
    // "none" = 由抽屉的使用方在自己的内容区放入口（例如文件面板里的常驻搜索条），
    // 这时不要退到右上角胶囊，免得同一个功能出现两个入口。
    if (m.drawerLauncher !== 'none') {
      const btn = mkEl('button', 'file-refresh panel-drawer-btn', '▤ ' + (m.launcherLabel || m.title || '面板'));
      btn.setAttribute('aria-controls', wrap.id);
      btn.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        setOpen(m.id, !s.open);
      });
      (function () {
        const U = window.APP_RENDER_UTILS;
        if (U && U.wireHeadNoDrag) U.wireHeadNoDrag(btn);
      })();
      s.btn = btn;
      let hostHead = null;
      if (m.drawerLauncher) {
        try {
          const host = stage.grid.querySelector('.panel[data-panel-id="' + String(m.drawerLauncher).replace(/"/g, '\\"') + '"]');
          hostHead = host ? host.querySelector('.panel-head') : null;
        } catch (e) { wbWarn(e); hostHead = null; }
      }
      if (hostHead) {
        const acts = hostHead.querySelector('.file-head-acts');
        if (acts) acts.insertBefore(btn, acts.firstChild); else hostHead.appendChild(btn);
      } else {
        if (!stage.drawerChip) {
          stage.drawerChip = mkEl('div', 'panel-drawer-chip');
          stage.el.appendChild(stage.drawerChip);
        }
        stage.drawerChip.appendChild(btn);
      }
    }

    // 给同场景的其它面板一个程序化入口（文件面板的「全局搜索」搜索条走这里）。
    // 面板重建时按对象身份删，避免旧 stage 的 cleanups 把新一份注册项删掉。
    const drawerApi = {
      open: function () { setOpen(m.id, true); },
      close: function () { setOpen(m.id, false); },
      toggle: function () { setOpen(m.id, !s.open); },
      isOpen: function () { return !!s.open; },
      swap: m.drawer === 'swap'   // 功能条据此判断“打开时会不会占掉常驻面板”，避免普通抽屉把常驻按钮也判成非激活
    };
    window.__kunDrawers = window.__kunDrawers || {};
    window.__kunDrawers[m.id] = drawerApi;
    stage.cleanups.push(function () {
      try {
        if (window.__kunDrawers && window.__kunDrawers[m.id] === drawerApi) delete window.__kunDrawers[m.id];
      } catch (e) { wbWarn(e); }
    });
    paint(s);
  });

  // Esc 收起最上层那个；Ctrl+Shift+F 之类的抽屉快捷键（只在本场景 active 时响应）
  const onKey = function (e) {
    // 只有当前场景能收 Esc / 快捷键：旧场景的监听还挂在 document 上，
    // 不判 active 会出现「按 Esc 关掉的是别的场景里藏着的抽屉」。
    try { if (!stage.el.classList.contains('active')) return; } catch (err) { return; }
    if (e.key === 'Escape' && openStack.length) {
      const top = openStack[openStack.length - 1];
      e.stopImmediatePropagation();
      setOpen(top.meta.id, false);
      return;
    }
    if (e.repeat) return;
    for (let i = 0; i < states.length; i++) {
      const st = states[i];
      if (!st.meta.shortcut || !shortcutHit(e, st.meta.shortcut)) continue;
      e.preventDefault();
      e.stopImmediatePropagation();
      // 快捷键只负责「打开」：再按一次保持打开并重新聚焦输入框，不当成开关；
      // 要收起走 Esc / 抽屉 ✕（避免在输入框里按 Ctrl+Shift+F 想继续搜却被关掉）。
      setOpen(st.meta.id, true);
      return;
    }
  };
  document.addEventListener('keydown', onKey, true);
  stage.cleanups.push(function () { document.removeEventListener('keydown', onKey, true); });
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
init().catch((err) => bootFail('初始化主流程', err));
