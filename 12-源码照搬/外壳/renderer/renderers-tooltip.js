// 渲染分区 · tooltip（2026-12-07 · 超线拆分）
//
// 本组面板：无（全局 data-tip / title 悬浮提示）
// 从 renderers.js 整段切出，块内实现一行未改；加载顺序见 index.html。
//
/* global wbWarn */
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
