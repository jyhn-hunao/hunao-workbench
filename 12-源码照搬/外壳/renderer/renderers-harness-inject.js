// renderers-harness-inject.js —— 引擎 harness 注入脚本的模板（2026-12-07 从 renderers-dev.js 拆出）
//
// HARNESS_FIX_JS 是一段要 executeJavaScript 的字符串：布局铺满 / 结构隐藏 / 滚动锚定都在里面。
// 模板里只留三个参数：widePinJs（铺满脚本）、nativeSide（是否原生侧栏）、pinJs（钉会话脚本）。
// 拆出来只为把 renderers-dev.js 压到 1500 行内，字符串内容一行未改。

function harnessFixJs(widePinJs, nativeSide, pinJs) {
  return `(() => {
    // 2026-11-20 卡顿治理：同值不写 —— 以前每次 fix 都无条件 setProperty，属性写入本身会再触发
    //   MutationObserver（attributes+style），形成「写样式 → 监听器 → 再 fix」的自激循环。
    const setIf = (el, prop, val, imp) => {
      try {
        if (el.style.getPropertyValue(prop) === val && el.style.getPropertyPriority(prop) === (imp ? 'important' : '')) return;
        el.style.setProperty(prop, val, imp ? 'important' : '');
      } catch (e) { window.__kunErr = e; }
    };
    // 框架元素缓存：以前每秒跑一次 [style*="grid-template-columns"] 这个全文档子串选择器（很贵）。
    //   缓存后在「还是同一个节点且样式没被顶掉」时直接复用；React 换根节点或样式被重置才重新扫。
    const pick = () => {
      const c = window.__kunFixFrame;
      if (c && c.isConnected) {
        const cv = c.style.gridTemplateColumns || '';
        if (cv.indexOf('minmax(') >= 0) return c;
      }
      const all = document.querySelectorAll('[style*="grid-template-columns"]');
      // 2026-11-26：优先认 AppFrame 根（CSS Module 类名带 frame）。只有它是要压的三列框架；
      //   以前取第一个含 minmax 的元素，0.2.2 里可能先撞上别的内联 grid，压错了就是整片空白。
      for (let i = 0; i < all.length; i++) {
        if (String(all[i].className || '').indexOf('frame') < 0) continue;
        const vf = all[i].style.gridTemplateColumns || '';
        if (vf.indexOf('minmax(') >= 0) { window.__kunFixFrame = all[i]; return all[i]; }
      }
      for (let i = 0; i < all.length; i++) {
        const v = all[i].style.gridTemplateColumns || '';
        if (v.indexOf('minmax(') >= 0) { window.__kunFixFrame = all[i]; return all[i]; }
      }
      return null;
    };
    let WIDE = '';   // 铺满诊断（「1列 1354/1386px」），每次 fix 刷新
    const fix = () => {
      const f = pick();
      if (!f) return false;
      // 会话列铺满（三重法的 ①+②，见文件上方「会话列铺满」那段实测说明）：每次 fix 都重算一次，
      // React 重渲染把 max-width 顶回去也能在一秒内纠回来；顺带把实测宽度留给下面的诊断。
      try { WIDE = ${widePinJs}; } catch (e) { wbWarn(e) }
      // 2026-12-01 nativeSidebar：不压列定义、不做结构隐藏 —— 引擎三列原样，
      //   左侧会话列表（窄面板下是抽屉）才能真的展开；只保留下面的顶栏清理与铺满。
      const NATIVE_SIDE = ${JSON.stringify(nativeSide)};
      const flow = f.querySelector('[data-chat-flow]') || f.querySelector('[data-phase]');
      if (!NATIVE_SIDE) {
        // 单轨道：配合下方结构隐藏，仅剩的中心列占满整个框架
        setIf(f, 'grid-template-columns', 'minmax(0, 1fr)', true);
        // ★列定义与子元素定位成对改★（2026-11-26 修）：0.2.2 的 AppFrame 三列是显式定位
        //   （.centerCol 写死 grid-column:2）。只压列定义时，它的 grid-column:2 会创建一条
        //   隐式 auto 列 —— 宽度由内容决定，会话列就塌成 ~380px 并贴到右边（用户截图那个形态）。
        //   这里把所有直接子元素归到第 1 列，中间列才真正吃满 1fr。幂等，每轮 fix 都重写一遍。
        {
          const fk = f.children;
          for (let i = 0; i < fk.length; i++) setIf(fk[i], 'grid-column', '1 / -1', true);
        }
        // 结构法：定位中心列（含聊天流/会话），隐藏框架其余非定位子元素（侧栏列/详情列）
        let center = null;
        if (flow) {
          let n = flow;
          while (n && n.parentElement && n.parentElement !== f) n = n.parentElement;
          if (n && n.parentElement === f) center = n;
        }
        // 保护：中心列未定位到就不做结构隐藏，避免整面板空白
        if (center) {
          const kids = f.children;
          for (let i = 0; i < kids.length; i++) {
            const c = kids[i];
            if (c === center) continue;
            // 2026-12-07：右栏留给文件预览抽屉 —— 收起 / 展开由 CSS 按 frame[data-rightbar-collapsed] 控制，
            //   这里再 display:none 就等于把「点文件看内容」整条路掐掉（用户反馈「点了没反应」的根因）。
            if (c.hasAttribute && c.hasAttribute('data-rightbar-col')) continue;
            let pos = 'static';
            try { pos = getComputedStyle(c).position; } catch (e) { wbWarn(e) }
            if (pos === 'absolute') continue;
            setIf(c, 'display', 'none', true);
          }
        }
        f.querySelectorAll('[data-side="sidebar"], [data-side="details"], [data-width-handle]').forEach(function (h) {
          setIf(h, 'display', 'none', true);
        });
      }
      // 会话顶栏 / 顶部工具条的清理只对「只显示聊天框」的老模式有意义；
      // native 下顶栏里有会话名与侧栏开关，藏了就没入口（2026-12-01）。
      if (!NATIVE_SIDE) {
        f.querySelectorAll('[data-phase]').forEach(function (r) {
          // ⚠ 这里以前还有一行「r.style.setProperty('--dsh-chat-content-width','100%','important')」，
          //   2026-09-20 第三波删掉：本版 [data-phase] 是连接状态小圆点按钮，不是会话相位容器，
          //   写在上面的宽度变量压根到不了会话列（实测列仍被 clamp 到 887px）。宽度改由
          //   文件上方 HARNESS_WIDE_PIN_JS 直接盖 [data-chat-flow] / [data-composer-card] 的 max-width
          //   并沿祖先链压变量——**不再依赖 [data-phase] 这个会跟着版本漂移的锚点**。
          // 隐藏不含聊天流的子元素（即会话顶栏；body 含 [data-chat-flow]，保留）
          const kids = r.children;
          let hasFlow = false;
          for (let j = 0; j < kids.length; j++) {
            if (kids[j].querySelector('[data-chat-flow]')) { hasFlow = true; break; }
          }
          if (!hasFlow) return;
          for (let j = 0; j < kids.length; j++) {
            const c = kids[j];
            if (c.querySelector('[data-chat-flow]')) continue;
            setIf(c, 'display', 'none', true);
          }
        });
        if (flow) {
          const sc = flow.parentElement;
          if (sc && sc.firstElementChild && sc.firstElementChild !== flow) {
            setIf(sc.firstElementChild, 'display', 'none', true);
          }
        }
      }
      return true;
    };
    fix();
    // ★幂等守卫（2026-09-20 第三波补）★：宿主会 dom-ready/did-finish-load 各投一次、之后连续 30 秒
    //   每 1.5 秒再投一次，不守卫就会攒出几十个 MutationObserver + 1 秒循环空转（pin_v3 那边踩过同一个坑，
    //   表现为面板小字周期乱跳 + 白扫 DOM）。现在：注入一次就 fix 一次（上面那行在守卫外），定时器只装一轮。
    // ★2026-11-20 卡顿治理★：observer 改为 350ms 合并触发（聊天流式输出时 childList 每秒几十次，
    //   以前每次都整轮 fix）；定时器 1s → 4s 只作保险；页面切到后台（隐藏场景）时整轮跳过。
    if (window.__kunActive === undefined) window.__kunActive = true;
    window.__kunSetActive = function (on) {
      window.__kunActive = !!on;
      // 唤醒时补一次：隐藏期间 React 可能已经重渲染过，回来先纠一次布局
      if (on && window.__kunScheduleFix) { try { window.__kunScheduleFix(); } catch (e) { window.__kunErr = e; } }
    };
    if (!window.__kunFixOn) {
      window.__kunFixOn = 1;
      let fixPending = false;
      const scheduleFix = () => {
        if (fixPending) return;
        fixPending = true;
        setTimeout(() => {
          fixPending = false;
          if (window.__kunActive === false) return;
          try { fix(); } catch (e) { window.__kunErr = e; }
        }, 350);
      };
      window.__kunScheduleFix = scheduleFix;
      try { new MutationObserver(scheduleFix).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] }); } catch (e) { wbWarn(e) }
      setInterval(() => { if (window.__kunActive === false) return; scheduleFix(); }, 4000);
    }
    // ---- 钉住「oa系统运维」会话：面板固定显示该会话，主窗口切换会话不跟随 ----
    // 2026-11-19 修：PIN_JS 必须在「返回 JSON 的 IIFE」里面执行。放在 IIFE 外面时，
    // executeJavaScript 的返回值是 PIN_JS（无 return）→ undefined → 宿主 JSON.parse 必抛（旧 P2-1）。
    ${pinJs}
    const all = document.querySelectorAll('[style*="grid-template-columns"]');
    const f2 = pick();
    const vals = [];
    for (let i = 0; i < all.length && i < 5; i++) vals.push(all[i].style.gridTemplateColumns);
    const rootEl = document.getElementById('root') || document.body;
    return JSON.stringify({
      found: !!f2,
      grid: f2 ? f2.style.gridTemplateColumns : '',
      grids: all.length,
      vals: vals,
      iframes: document.querySelectorAll('iframe').length,
      hasPhase: document.querySelectorAll('[data-phase]').length,
      hasChatFlow: document.querySelectorAll('[data-chat-flow]').length,
      wide: WIDE,   // 铺满实测：「1列 1576/1592px」= 铺满几列 · 列宽/可用宽（宿主把它显示在面板标题行）
      // 右栏（文件预览抽屉）状态：none = 容器不在（引擎换版，选择器漂了）/ collapsed = 收起 /
      //   open = 抽屉展开 / fullscreen = 全屏展开。见 renderers-dev.js 的 HARNESS_RIGHTBAR_CSS。
      rightbar: (function () {
        try {
          const col = document.querySelector('[data-rightbar-col]');
          if (!col || !col.parentElement) return 'none';
          if (col.parentElement.hasAttribute('data-rightbar-fullscreen')) return 'fullscreen';
          return col.parentElement.hasAttribute('data-rightbar-collapsed') ? 'collapsed' : 'open';
        } catch (e) { return 'err'; }
      })(),
      rootKids: rootEl ? rootEl.children.length : -1,
      title: document.title,
      url: location.href
    });
  })();
  `;
}
