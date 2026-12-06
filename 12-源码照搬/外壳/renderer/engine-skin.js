/* 引擎同源皮肤（2026-12-03 改为「皮肤驱动」）
   ============================================================================
   作用：把外壳当前的皮肤（skins.js 里的 CATALOG[id].engine）注入到所有引擎 webview，
   让 DSH 对话界面 / 原生设置弹窗与外壳同一套材质、同一深浅。

   机制：
   - 只接管 partition 以 persist:harness 开头的 webview；网页 AI（persist:webai-*）、
     本地网页（persist:view-*）不碰。
   - 皮肤/深浅变化 → 移除旧 CSS 重新插入（引擎 CSS 里的令牌是按当前皮肤展开的）。
   - guest 的 body[data-ds-dark-theme] 会掰到与外壳同一深浅，否则代码高亮 / 图标仍按
     另一套渲染，出现「浅底浅字」；只改这一个属性，不动引擎 store 与设置。
   - 不改引擎包内文件（升级整目录覆盖），只从外壳注入。

   ⛔ 不要在 styles-*.css / 引擎包里再写一份引擎色；要改配色只改 skins.js 的 core。 */
(function () {
  'use strict';

  const seen = new WeakMap();   // webview -> { cssKey, skinId, gen }
  const cssCache = new Map();   // skinId -> css 文本

  function registry() { return window.__wbSkins; }
  function currentDef() {
    const r = registry();
    return r ? r.currentDef() : null;
  }
  function mode() {
    return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
  }
  function isEngine(wv) {
    const p = wv.getAttribute && wv.getAttribute('partition');
    if (!p || p.indexOf('persist:harness') !== 0) return false;
    // 场景 0 的 #harness-webview 是 index.html 里的静态标签，在当前 Electron 里只是普通
    // HTMLElement（ctor=HTMLElement、没有 insertCSS），加载不了内容也不该被注入 —— 直接跳过。
    // 真正的引擎面板（persist:harness-panel-*，pet-ai / cd-ai 等）都是真 webview，有 insertCSS。
    // 每次调用都重新判断：真 webview 在页面极早期可能还没挂上方法，方法一出现就会被 hook。
    return typeof wv.insertCSS === 'function';
  }

  // 1. 按皮肤生成两套规则：guest 的 <html data-wb-theme> 决定吃哪一套
  function buildCss(def) {
    if (!def) return '';
    if (cssCache.has(def.id)) return cssCache.get(def.id);
    const L = def.engine.light;
    const D = def.engine.dark;
    const light = [];
    const dark = [];
    Object.keys(L).forEach(function (name) { light.push(name + ':' + L[name] + ' !important;'); });
    Object.keys(D).forEach(function (name) { dark.push(name + ':' + D[name] + ' !important;'); });
    const selL = 'html[data-wb-theme="light"] body,html[data-wb-theme="light"] body[data-ds-dark-theme]';
    const selD = 'html[data-wb-theme="dark"] body,html[data-wb-theme="dark"] body[data-ds-dark-theme]';
    const css = [
      '/* 工作台注入 · 引擎同源皮肤 ' + def.id + '（改色请改 外壳/renderer/skins.js） */',
      'html[data-wb-theme="light"]{color-scheme:light}',
      'html[data-wb-theme="dark"]{color-scheme:dark}',
      selL + '{' + light.join('') + '}',
      selD + '{' + dark.join('') + '}',
      'html[data-wb-theme="light"] ::selection{background:' + L['--dsw-alias-bg-document-selection'] + '}',
      'html[data-wb-theme="dark"] ::selection{background:' + D['--dsw-alias-bg-document-selection'] + '}'
    ].join('\n');
    cssCache.set(def.id, css);
    return css;
  }

  // 2. 给一个 guest 打皮肤：换皮肤时先撤旧样式再插新的；深浅每次同步
  async function paint(wv) {
    if (!wv || wv.tagName !== 'WEBVIEW' || !isEngine(wv)) return;
    const def = currentDef();
    if (!def) return;
    let rec = seen.get(wv);
    if (!rec) { rec = { cssKey: '', skinId: '', gen: 0 }; seen.set(wv, rec); }
    // 并发闸：scan / paintAll / 事件可能同一拍进来，重复 insertCSS 会留下撤不掉的旧皮肤样式
    if (rec.painting) { rec.again = true; return; }
    rec.painting = true;
    try {
    if (rec.skinId !== def.id) {
      const oldKey = rec.cssKey;
      rec.skinId = def.id;
      rec.cssKey = '';
      rec.gen += 1;
      if (oldKey && oldKey !== 'ok' && typeof wv.removeInsertedCSS === 'function') {
        try { await wv.removeInsertedCSS(oldKey); } catch (e) { /* 可静默：页面已卸载，旧 key 自然失效 */ }
      }
    }
    try {
      if (!rec.cssKey) {
        const gen = rec.gen + 1;
        rec.gen = gen;
        const key = await wv.insertCSS(buildCss(def));
        // 插入期间又换了皮肤：把这次的结果撤掉，交给下一拍
        if (rec.gen !== gen) {
          if (key && typeof wv.removeInsertedCSS === 'function') {
            try { await wv.removeInsertedCSS(key); } catch (e) { /* 可静默：同上一行，页面可能已卸载 */ }
          }
        } else {
          rec.cssKey = key || 'ok';
          rec.failCount = 0;
          // 每次启动只记一条：证明「重启后真注上了」，排障时看 server.log 有没有 engine-skin 行
          if (!window.__wbSkinLogOnce) {
            window.__wbSkinLogOnce = 1;
            try { wbWarn('注入成功 ' + def.id + '/' + mode() + ' ' + (wv.getAttribute('partition') || ''), 'engine-skin'); } catch (e) { /* 可静默：日志失败不影响注入 */ }
          }
        }
      }
    } catch (e) {
      /* 可静默：还没挂到文档 / 正在导航。不能只靠 1.5s 扫描——重启后首屏白一下很明显，短退避重试三次 */
      try { if (!window.__wbSkinFailLog) { window.__wbSkinFailLog = 1; wbWarn('插入失败：' + ((e && e.message) || e), 'engine-skin'); } } catch (x) { /* 可静默：日志自身失败 */ }
      rec.failCount = (rec.failCount || 0) + 1;
      if (rec.failCount <= 3) {
        setTimeout(function () { paint(wv); }, 300 * rec.failCount);
      }
    }
    try {
      // 3. 把 guest 自己的深浅状态掰到同一边（代码高亮 / 图标按它分支）
      const dark = mode() === 'dark' ? 'true' : 'false';
      await wv.executeJavaScript(
        '(function(){var d=' + dark + ';' +
        'document.documentElement.dataset.wbTheme=' + JSON.stringify(mode()) + ';' +
        'function fix(){var n=[document.documentElement,document.body];for(var i=0;i<n.length;i++){var b=n[i];if(!b)continue;' +
        'if(d&&!b.hasAttribute("data-ds-dark-theme"))b.setAttribute("data-ds-dark-theme","");' +
        'if(!d&&b.hasAttribute("data-ds-dark-theme"))b.removeAttribute("data-ds-dark-theme");}}' +
        'fix();' +
        'if(!window.__wbSkinWatch){window.__wbSkinWatch=new MutationObserver(fix);' +
        'window.__wbSkinWatch.observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:["data-ds-dark-theme"]});}' +
        'return 0;})()'
      );
    } catch (e) { /* 可静默：同上 */ }
    } finally {
      rec.painting = false;
      if (rec.again) { rec.again = false; paint(wv); }
    }
  }

  function paintAll() {
    const list = document.querySelectorAll('webview');
    for (let i = 0; i < list.length; i += 1) paint(list[i]);
  }

  // 4. 页面重载 / 导航 / 重启后旧 insertCSS 的 key 全部失效 —— 一律清记录再重插
  function resetAndPaint(wv) {
    const rec = seen.get(wv);
    if (rec) { rec.cssKey = ''; rec.skinId = ''; rec.gen += 1; rec.again = false; rec.failCount = 0; }
    paint(wv);
  }

  function hook(wv) {
    if (!wv || wv.__wbSkinHooked || !isEngine(wv)) return;
    wv.__wbSkinHooked = true;
    ['dom-ready', 'did-finish-load', 'did-stop-loading', 'did-navigate', 'did-start-loading'].forEach(function (ev) {
      wv.addEventListener(ev, function () { resetAndPaint(wv); });
    });
    paint(wv);
  }

  function scan() {
    const list = document.querySelectorAll('webview');
    // 一次性诊断：启动后第一次扫描看到的 webview 与分区（排障时看 server.log 这一行）
    if (!window.__wbScanLog) {
      window.__wbScanLog = 1;
      try {
        const arr = [];
        for (let i = 0; i < list.length; i += 1) {
          const w = list[i];
          arr.push((w.id || w.tagName) + '[partition=' + (w.getAttribute('partition') || '空') +
            ',css=' + (typeof w.insertCSS) + ']' + (isEngine(w) ? '✓引擎' : '·跳过'));
        }
        wbWarn('扫描到 ' + list.length + ' 个 webview：' + (arr.join(' | ') || '无'), 'engine-skin');
      } catch (e) { /* 可静默：诊断文本构造失败不影响主流程 */ }
    }
    for (let i = 0; i < list.length; i += 1) {
      const wv = list[i];
      hook(wv);
      const rec = seen.get(wv);
      // 首轮注入可能赶上页面还在导航：没打上（或皮肤已换）就补
      if (wv.__wbSkinHooked && (!rec || !rec.cssKey || rec.skinId !== (currentDef() || {}).id)) paint(wv);
    }
  }

  // 5. 对账（重启后真正救场的一层）：不看本地记录，直接问 guest「现在生效的是哪套」
  //    页面底色令牌 --dsw-alias-bg-base 与实际皮肤不符、或 data-wb-theme 丢了 ⇒ 清记录重插
  async function verify(wv) {
    const def = currentDef();
    if (!def) return true;
    const want = mode();
    const exp = String((def.engine[want] || {})['--dsw-alias-bg-base'] || '').trim();
    if (!exp) return true;
    try {
      const r = await wv.executeJavaScript(
        '(function(){var e=document.documentElement;var b=document.body||e;' +
        'var cs=getComputedStyle(b);return {theme:(e.dataset.wbTheme||""),' +
        'v:(cs.getPropertyValue("--dsw-alias-bg-base")||"").trim()};})()'
      );
      return !!(r && r.theme === want && r.v && r.v.toLowerCase() === exp.toLowerCase());
    } catch (e) { return true; }   // 读不到（页面没 ready / 正在导航）≠ 皮肤失效，交给 dom-ready 与 scan
  }

  function reconcile() {
    const list = document.querySelectorAll('webview');
    for (let i = 0; i < list.length; i += 1) {
      const wv = list[i];
      if (!wv.__wbSkinHooked || !isEngine(wv)) continue;
      verify(wv).then(function (ok) {
        if (ok) return;
        const rec = seen.get(wv);
        if (rec) { rec.cssKey = ''; rec.skinId = ''; }
        paint(wv);
      });
    }
  }

  // 5. 起监视：新 DOM + 皮肤切换 + 深浅切换 + 低频兜底（面板休眠唤醒会重挂 webview）
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', scan);
  } else {
    scan();
  }
  let scanTimer = 0;
  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(function () { scanTimer = 0; scan(); }, 150);
  }
  try {
    new MutationObserver(scheduleScan).observe(document.body, { childList: true, subtree: true });
  } catch (e) { /* 可静默：老内核没有 MutationObserver，靠下面的定时器兜底 */ }
  // src / partition 是脚本改上去的（静态标签里是空的）：改完立刻接管，别等 Dom 结构变化那 150ms
  try {
    new MutationObserver(function (muts) {
      for (let i = 0; i < muts.length; i += 1) {
        const t = muts[i].target;
        if (t && t.tagName === 'WEBVIEW') { hook(t); resetAndPaint(t); }
      }
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['src', 'partition'] });
  } catch (e) { /* 可静默：同上 */ }
  new MutationObserver(function () { paintAll(); }).observe(document.documentElement, {
    attributes: true, attributeFilter: ['data-theme']
  });
  document.addEventListener('wb:skin', function () { paintAll(); });
  setInterval(scan, 1500);
  setInterval(reconcile, 4000);

  // 6. 调试入口：控制台 __wbEngineSkin.paintAll() 强制重刷；.reconcile() 强对对账
  window.__wbEngineSkin = {
    css: function () { return buildCss(currentDef()); },
    paintAll: paintAll,
    scan: scan,
    reconcile: reconcile
  };
})();
