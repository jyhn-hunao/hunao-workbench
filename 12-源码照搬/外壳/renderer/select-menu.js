// 自绘 select 下拉（2026-12-03）
// 为什么不再用原生弹层：Windows/Electron 下原生 <select> 的下拉是独立合成层，
// 父级一旦有 backdrop-filter / transform（设置弹窗遮罩、右侧抽屉滑入）或旁边压着 webview，
// 第一次点开会闪一下、甚至直接缩回去。逐个容器去 blur/transform 是打补丁，这里统一接管：
// 关闭态仍是原生 <select>（value / change / required 都不变），点开时画一个 DOM 菜单，
// 选中后回写 selectedIndex，并像原生一样派发 input + change。
//
// ⚠ 本文件挂在 index.html 的 renderers-part 热更新链上：⟳ 会整份重载。
//    重载前先执行 __wbSelectMenuCleanup 解绑旧监听，避免监听器越叠越多。
(function () {
  'use strict';

  if (window.__wbSelectMenuCleanup) {
    try { window.__wbSelectMenuCleanup(); } catch (e) { /* 可静默：旧实例清理失败不影响新实例接管，最坏只是多一份监听 */ }
  }

  var pop = null;       // 当前菜单节点（复用，不每次重建）
  var cur = null;       // 当前打开菜单对应的 select
  var items = [];       // 菜单项节点，按显示顺序（不含分组标题）
  var active = -1;      // 键盘高亮项
  var mo = null;        // 监听当前 select 的 option 变化
  var openedAt = 0;     // 打开时间戳：刚打开那一瞬的焦点 / 滚动余波不算「用户走开」（2026-12-04）

  function warn(e) { try { wbWarn(e, 'wbSelectMenu'); } catch (_) { /* 可静默：日志口本身不可用时，不能再抛 */ } }

  function safeFocus(sel) {
    try { sel.focus({ preventScroll: true }); }
    catch (e) { /* 可静默：极旧内核不支持 focus(options)；焦点没落上不影响选择结果 */ }
  }

  function isPicker(sel) {
    return !!sel && sel.tagName === 'SELECT' && !sel.disabled && !sel.multiple &&
      (!sel.size || sel.size <= 1);
  }

  function optDisabled(opt) {
    if (!opt || opt.hidden) return true;
    if (opt.disabled) return true;
    var p = opt.parentNode;
    return !!(p && p.tagName === 'OPTGROUP' && p.disabled);
  }

  function closestSel(node) {
    try { return node && node.closest ? node.closest('select') : null; }
    catch (e) { /* 可静默：事件目标可能是文本/代理节点，closest 不存在就当没点到 select */ return null; }
  }

  function ensurePop() {
    if (pop) return pop;
    pop = document.createElement('div');
    pop.className = 'wb-sel-pop';
    pop.id = 'wb-sel-pop';
    pop.setAttribute('role', 'listbox');
    // 菜单自身吃掉 mousedown：别让页面上的"点外关闭"逻辑把菜单点没了；
    // 但点在菜单空白/滚动条上要放行，否则滚动条拖不动
    pop.addEventListener('mousedown', function (e) {
      if (e.target === pop) return;
      e.preventDefault();
      e.stopPropagation();
    }, true);
    pop.addEventListener('click', function (e) {
      var item = e.target && e.target.closest ? e.target.closest('.wb-sel-item') : null;
      if (!item || item.classList.contains('is-disabled')) return;
      e.preventDefault();
      e.stopPropagation();
      choose(item.__opt);
    }, false);
    document.body.appendChild(pop);
    return pop;
  }

  function addOption(opt) {
    if (opt.hidden) return;
    var row = document.createElement('div');
    row.className = 'wb-sel-item' + (opt.selected ? ' is-sel' : '') + (optDisabled(opt) ? ' is-disabled' : '');
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', opt.selected ? 'true' : 'false');
    if (optDisabled(opt)) row.setAttribute('aria-disabled', 'true');
    row.__opt = opt;

    var tick = document.createElement('span');
    tick.className = 'wb-sel-tick';
    tick.textContent = opt.selected ? '✓' : '';
    var txt = document.createElement('span');
    txt.className = 'wb-sel-txt';
    txt.textContent = opt.textContent || opt.label || opt.value || '';
    row.appendChild(tick);
    row.appendChild(txt);
    pop.appendChild(row);
    items.push(row);
  }

  function build(sel) {
    var p = ensurePop();
    p.innerHTML = '';
    items = [];
    active = -1;
    Array.prototype.forEach.call(sel.children, function (node) {
      if (node.tagName === 'OPTGROUP') {
        if (node.label) {
          var g = document.createElement('div');
          g.className = 'wb-sel-group';
          g.textContent = node.label;
          p.appendChild(g);
        }
        Array.prototype.forEach.call(node.children, function (o) {
          if (o.tagName === 'OPTION') addOption(o);
        });
      } else if (node.tagName === 'OPTION') {
        addOption(node);
      }
    });
    if (!items.length) {
      var empty = document.createElement('div');
      empty.className = 'wb-sel-empty';
      empty.textContent = '没有选项';
      p.appendChild(empty);
    }
    // 打开时从当前选中项开始，按 ↑↓ 不会先跳一格
    for (var i = 0; i < items.length; i++) {
      if (items[i].classList.contains('is-sel')) { active = i; break; }
    }
    paintActive();
  }

  function paintActive() {
    for (var i = 0; i < items.length; i++) items[i].classList.toggle('is-active', i === active);
    if (active >= 0 && items[active] && items[active].scrollIntoView) {
      try { items[active].scrollIntoView({ block: 'nearest' }); }
      catch (e) { /* 可静默：滚动只为把高亮项带进可视区，失败不影响选择 */ }
    }
  }

  function place(sel) {
    var r = sel.getBoundingClientRect();
    pop.style.visibility = 'hidden';
    pop.style.display = 'block';
    pop.style.minWidth = Math.max(150, Math.round(r.width)) + 'px';
    pop.style.maxWidth = Math.max(150, Math.min(420, window.innerWidth - 16)) + 'px';
    pop.style.left = '0px';
    pop.style.top = '0px';
    var w = pop.offsetWidth;
    var h = pop.offsetHeight;
    var left = r.left;
    if (left + w > window.innerWidth - 8) left = window.innerWidth - w - 8;
    if (left < 8) left = 8;
    var top = r.bottom + 4;
    if (top + h > window.innerHeight - 8) {
      var above = r.top - 4 - h;
      top = above >= 8 ? above : Math.max(8, window.innerHeight - h - 8);
    }
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';
    pop.style.visibility = '';
  }

  function open(sel) {
    if (!isPicker(sel)) return;
    if (cur && cur !== sel) close(false);
    cur = sel;
    openedAt = Date.now();
    ensurePop();
    build(sel);
    place(sel);
    paintActive();
    sel.setAttribute('aria-expanded', 'true');
    // 2026-12-04：焦点仍按原生习惯落到 select（键盘 ↑↓ / Esc 要用）；但两道关闭逻辑已改成
    //   「guest 抢焦点不算走开」+「宿主焦点自愈不抢 select」，所以这里聚焦不会再触发菜单闪没。
    safeFocus(sel);
    // option 被代码整体替换时重建菜单，别拿旧 OPTION 引用回写
    if (mo) { mo.disconnect(); mo = null; }
    try {
      mo = new MutationObserver(function () {
        if (!cur) return;
        if (!cur.isConnected) { close(false); return; }
        build(cur);
        place(cur);
      });
      mo.observe(sel, { childList: true, subtree: true });
    } catch (e) { warn(e); }
  }

  function close(refocus) {
    var sel = cur;
    cur = null;
    active = -1;
    openedAt = 0;
    if (mo) { mo.disconnect(); mo = null; }
    if (pop) {
      pop.style.display = 'none';
      pop.innerHTML = '';
    }
    items = [];
    if (sel) {
      sel.removeAttribute('aria-expanded');
      if (refocus) safeFocus(sel);
    }
  }

  function choose(opt) {
    var sel = cur;
    if (!sel || !opt) return;
    if (!opt.isConnected || sel.disabled || optDisabled(opt)) { close(true); return; }
    var idx = opt.index;
    if (idx === sel.selectedIndex) { close(true); return; }
    close(false);
    sel.selectedIndex = idx;
    // 原生 select 的顺序是 input → change；业务里的过滤/刷新都挂 change，必须补
    sel.dispatchEvent(new Event('input', { bubbles: true }));
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    safeFocus(sel);
  }

  function move(dir) {
    if (!items.length) return;
    var i = active;
    if (i < 0 || i >= items.length) {
      i = dir > 0 ? -1 : items.length;
    }
    for (var n = 0; n < items.length; n++) {
      i += dir;
      if (i < 0) i = items.length - 1;
      if (i >= items.length) i = 0;
      if (!items[i].classList.contains('is-disabled')) { active = i; paintActive(); return; }
    }
  }

  function onDown(e) {
    if (e && e.button != null && e.button !== 0) return;
    var sel = closestSel(e.target);
    if (sel && isPicker(sel)) {
      e.preventDefault();
      if (cur === sel) close(true);
      else open(sel);
      return;
    }
    if (cur && (!pop || !pop.contains(e.target))) close(false);
  }

  // 阻止原生 select 在 mousedown 时弹系统菜单；也挡住页面其它"点外关闭"监听
  function onMouseDown(e) {
    if (e && e.button != null && e.button !== 0) return;
    var sel = closestSel(e.target);
    if (sel && isPicker(sel)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (cur && pop && pop.contains(e.target)) {
      if (e.target === pop) return;   // 菜单空白/滚动条：放行，滚动条才能拖
      e.preventDefault();
      e.stopPropagation();
    }
  }

  function onKey(e) {
    if (e.ctrlKey || e.metaKey) return;

    function eat() {
      e.preventDefault();
      e.stopImmediatePropagation();
    }

    if (!cur) {
      // 菜单没开时只截会弹原生下拉的组合：Enter / Space / Alt+↓ / F4；普通方向键仍交给原生直接改值
      var only = closestSel(e.target);
      if (!only || !isPicker(only)) return;
      if (e.key === 'Enter' || e.key === ' ' || (e.altKey && e.key === 'ArrowDown') || (e.key === 'F4' && !e.altKey)) { eat(); open(only); }
      return;
    }

    var inSel = e.target === cur;
    var inPop = pop && pop.contains(e.target);
    // 菜单开着时 Esc 一律收：鼠标点开不抢焦点，焦点可能在 webview / 别处，不能只看 e.target
    if (e.key === 'Escape') { eat(); close(true); return; }
    if (!inSel && !inPop) return;
    if (e.key === 'Tab') { close(false); return; }
    if (e.key === 'F4' && !e.altKey) { eat(); return; }   // 菜单已开时别让 F4 再弹原生层

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      eat();
      if (!pop || pop.style.display === 'none') { open(cur); return; }
      move(e.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (e.key === 'Home' || e.key === 'End') {
      eat();
      if (!pop || pop.style.display === 'none') return;
      active = e.key === 'Home' ? 0 : items.length - 1;
      if (items[active] && items[active].classList.contains('is-disabled')) move(e.key === 'Home' ? 1 : -1);
      else paintActive();
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      eat();
      if (!pop || pop.style.display === 'none') { open(cur); return; }
      if (active >= 0 && items[active]) choose(items[active].__opt);
      else close(true);
      return;
    }
    if (e.key.length === 1 && !e.altKey) {
      // 首字母 / 数字跳转：和原生一样，输入字符定位到最近一个以它开头的选项
      if (!pop || pop.style.display === 'none') return;
      eat();   // 先挡住原生 typeahead，否则它会在菜单下面偷偷把值改掉
      var ch = e.key.toLowerCase();
      for (var i = 1; i <= items.length; i++) {
        var k = (active + i) % items.length;
        var tx = (items[k].textContent || '').toLowerCase();
        if (tx.charAt(0) === ch && !items[k].classList.contains('is-disabled')) {
          active = k;
          paintActive();
          break;
        }
      }
    }
  }

  // 2026-12-04：焦点被 <webview> 抢走不算「用户走开」。
  //   抽屉压在 AI 面板上时，select 一聚焦，宿主那边的「焦点自愈」(renderers-devfiles.js) 会把焦点送回 guest；
  //   原来这里一 focusout 就 close ⇒ 用户看到「下拉点开闪一下就没了」。
  function isGuestFocus(ae) {
    if (!ae) return false;
    return ae.tagName === 'WEBVIEW' || !!(ae.closest && ae.closest('webview'));
  }

  function onFocusIn(e) {
    if (!cur) return;
    if (Date.now() - openedAt < 120) return;   // 刚打开：焦点交接的余波
    if (e.target === cur || (pop && pop.contains(e.target))) return;
    if (isGuestFocus(e.target)) return;
    close(false);
  }

  // 焦点离开 select（面板被重建 / 切场景 / 点走）就收菜单，避免菜单飘在已经没了的下拉上
  function onFocusOut(e) {
    if (!cur || e.target !== cur) return;
    setTimeout(function () {
      if (!cur) return;
      if (Date.now() - openedAt < 120) return;
      var ae = document.activeElement;
      if (ae === cur) return;
      if (!ae || ae === document.body || ae === document.documentElement) return;   // 焦点掉到空处：点外 / 失焦另有处理
      if (isGuestFocus(ae)) return;   // AI 面板抢回焦点：菜单继续开
      close(false);
    }, 0);
  }

  function onScroll(e) {
    if (!cur) return;
    if (pop && pop.contains(e.target)) return;
    if (Date.now() - openedAt < 120) return;
    close(false);
  }

  function onWinBlur() {
    setTimeout(function () {
      if (!cur) return;
      if (Date.now() - openedAt < 150) return;
      if (isGuestFocus(document.activeElement)) return;   // 焦点交给 guest，窗口没真的切走
      if (document.hasFocus()) return;
      close(false);
    }, 0);
  }
  function onResize() { close(false); }

  function cleanup() {
    close(false);
    document.removeEventListener('pointerdown', onDown, true);
    document.removeEventListener('mousedown', onMouseDown, true);
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('focusin', onFocusIn, true);
    document.removeEventListener('focusout', onFocusOut, true);
    document.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('blur', onWinBlur);
    window.removeEventListener('resize', onResize);
    if (pop && pop.parentNode) pop.parentNode.removeChild(pop);
    pop = null;
    items = [];
    window.__wbSelectMenuCleanup = null;
  }

  document.addEventListener('pointerdown', onDown, true);
  document.addEventListener('mousedown', onMouseDown, true);
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('focusin', onFocusIn, true);
  document.addEventListener('focusout', onFocusOut, true);
  document.addEventListener('scroll', onScroll, true);
  window.addEventListener('blur', onWinBlur);
  window.addEventListener('resize', onResize);
  window.__wbSelectMenuCleanup = cleanup;
})();
