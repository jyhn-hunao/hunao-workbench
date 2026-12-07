// renderer 分区 · drawer（2026-12-07 · 超线拆分）
//
// 抽屉 / swap 面板：右侧功能条、开合、与 AI 面板互换。
// 块内实现一行未改；从 renderer.js 整段切出，加载顺序见 index.html。
//
/* global HIBERNATE_TIP, SCENE_CACHE_MAX, SCENE_GUEST_MAX, countGuests, el, hibernatableOf, hibernatePanel, kRender, mkEl, mkPanel, nextPaint, planTrim, pumpHibernate, reviveHibernatedPanels, scheduleGuestTrim, schedulePrewarm, stageGuestCount, wbWarn, whenIdle */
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
