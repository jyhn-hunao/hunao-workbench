// 渲染分区 · social（从 renderers.js 拆出 · 2026-11-27 · M2）
//
// 本组面板：channels · links · embed
// 为什么按领域一个文件：renderers.js 已 2.9 万行，改一个面板就是一整文件 diff；
//   同领域的面板一起改、一起 review、一起回滚，比一个类型一个碎文件好找。
//
// ⚠ 本文件**不声明** var renderers = {}（那是 renderers.js 的活），只往上面挂 type；
// ⚠ 顶层声明一律 function，不用 const/let —— ⟳ 会带时间戳重复加载本文件，重复声明会直接报错；
// ⚠ 加载顺序：renderers.js 在前（建对象 + 共享 helper），本文件在后（挂 type）。
//
// ============ channels：多个平台通道收进一个面板（2026-11-18；2026-11-24 改布局）============
// 用户要求：面板不要每个通道都占一个区域；通道并列在一整块「通道」面板里。
// 加平台 = social.json 的 meta.channels 数组加一项，不再加 top-level panel。
// 每个 cell 是 renderers.chan 的状态卡（状态/概览/标签/问题/动作/最近一条/详情折叠）；
// 参数与自检清单统一在场景「设置」卡里（2026-11-25 起，通道卡不再挂 ⚙）。
// 列数交给 CSS 的 auto-fit（minmax 220px）：默认半屏三列约 250px/张，拉宽后每张自动变宽；
// 面板再窄就换行，不再把三张卡硬挤到完全读不了。
/* global el, renderers, resolveEmbedUA, wbWarn */
renderers.channels = function (body, meta, head) {
  body.classList.add('ch-hub');
  var list = (Array.isArray(meta.channels) ? meta.channels : []).filter(function (x) {
    return x && (x.key || x.channel);
  });
  var row = document.createElement('div');
  row.className = 'ch-hub-row';
  body.appendChild(row);

  var cleanups = [];
  list.forEach(function (ch) {
    var cell = document.createElement('div');
    cell.className = 'ch-hub-cell';
    row.appendChild(cell);
    var m = Object.assign({}, meta, ch);
    m.channel = String(ch.key || ch.channel || '');
    m.selfCheck = !!ch.selfCheck;
    m.console = String(ch.console || '');
    m.consolePanel = String(ch.consolePanel || '');
    m.sessionId = String(meta.sessionId || '');
    m.sessionTitle = String(meta.sessionTitle || '');
    var ret = renderers.chan(cell, m, head);
    if (typeof ret === 'function') cleanups.push(ret);
  });

  var collapsed = false;
  if (head && typeof head.appendChild === 'function') {
    // 人格表达（回复风格 / 关系与情绪 / 聊天档案库 / 安全闸门）统一在
    // 「胡闹的大肥鱼 → 设置」；这里只留只读闸门状态，避免同一设置出现两扇门。
    var gateState = document.createElement('span');
    gateState.className = 'ch-gate-state';
    gateState.textContent = '闸门 读取中…';
    gateState.title = '外发安全闸门状态：QQ 代理是否在听、今日拦了几条；配置在「胡闹的大肥鱼 → 设置 → 边界」';
    head.appendChild(gateState);

    function refreshGate() {
      if (typeof window.__outboundStatus !== 'function') return;
      Promise.resolve(window.__outboundStatus()).then(function (s) {
        if (!s) {
          gateState.textContent = '闸门 未接上';
          gateState.className = 'ch-gate-state is-warn';
          return;
        }
        var qqOn = !(s.channels && s.channels.qq === false);
        var qqBad = !!(qqOn && s.qq && s.qq.proxy && !s.qq.applied);
        var on = !!s.enabled;
        var bad = on && (qqBad || (qqOn && s.qq && s.qq.proxy && !s.listening) || !s.upstreamOk);
        var n = (s.today && s.today.blocked) || 0;
        gateState.textContent = '闸门 ' + (on ? '开' : '关')
          + (on && s.mode === 'shadow' ? '·只记' : '')
          + (qqBad ? '·QQ待接管' : '')
          + (on && n ? '·今日拦 ' + n : '');
        gateState.className = 'ch-gate-state ' + (!on ? 'is-off' : (bad ? 'is-warn' : 'is-ok'));
        gateState.title = '外发安全闸门：' + (on ? '开' : '关')
          + ' · 模式 ' + (s.mode === 'shadow' ? '只记录' : '真拦')
          + ' · 代理 ' + (s.listening ? ('在听 ' + s.port) : '未起')
          + ' · 上游 ' + (s.upstreamOk ? '通' : '不通')
          + ' · QQ ' + (s.qq && s.qq.applied ? '已过闸门' : '直连 / 待接管')
          + '；配置在「胡闹的大肥鱼 → 设置 → 边界」';
      }).catch(function () { /* 状态读不到就不显示，不打扰 */ });
    }
    refreshGate();
    var gateTimer = setInterval(refreshGate, 8000);
    cleanups.push(function () { clearInterval(gateTimer); });

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ch-hub-toggle';
    btn.textContent = '收起';
    btn.title = '收起通道卡片（只留标题行；再点「展开」恢复）';
    btn.addEventListener('click', function () {
      collapsed = !collapsed;
      body.classList.toggle('is-collapsed', collapsed);
      btn.textContent = collapsed ? '展开' : '收起';
      btn.title = collapsed ? '展开通道卡片（恢复内容）' : '收起通道卡片（只留标题行）';
    });
    head.appendChild(btn);
  }

  return function () {
    cleanups.forEach(function (f) {
      try { f(); } catch (e) { wbWarn(e); }
    });
  };
};

renderers.embed = (body, meta, head) => {  body.classList.add('embed-panel');
  let url = String(meta.url || '');
  const A = window.app && window.app.app;   // app = 宿主通用能力（开外链/定位路径），不占任何场景命名空间
  const pid = String(meta.id || 'panel');
  const storeKey = 'app.embed.on.' + pid;
  const launchPaths = (Array.isArray(meta.launchPaths) ? meta.launchPaths : [meta.launchPath])
    .filter((p) => typeof p === 'string' && p);
  let wv = null;
  let disposed = false;
  let retryTimer = null;
  let retryLeft = 0;
  let urlResolving = false;   // @site: 前缀解析进行中（2026-11-18，防重复挂载）

  // 记住"内置还是没内置"：默认内置；用户点了取消内置就一直是取消状态，直到自己切回来
  let embedded = true;
  try { if (window.localStorage.getItem(storeKey) === '0') embedded = false; } catch (e) { wbWarn(e) }
  const remember = (on) => { try { window.localStorage.setItem(storeKey, on ? '1' : '0'); } catch (e) { wbWarn(e) } };

  const msg = el('div', 'embed-msg', '');
  body.appendChild(msg);
  const clearCards = () => {
    const c = body.querySelectorAll('.embed-fail, .embed-off');
    for (let i = 0; i < c.length; i++) c[i].remove();
  };
  const showMsg = (t) => { msg.textContent = t; msg.style.display = ''; };
  const hideMsg = () => { msg.style.display = 'none'; };

  // 桌面启动：按候选顺序试，第一个打开成功就停（用桌面快捷方式 = 等价双击）
  const needsRetry = () => (!wv || !!body.querySelector('.embed-fail'));   // 页面好好的就别去折腾它
  const launch = async (statusEl) => {
    if (!launchPaths.length) return false;
    let ok = false;
    for (let i = 0; i < launchPaths.length; i++) {
      const p = launchPaths[i];
      try {
        const r = A && A.openPath ? await A.openPath(p) : (window.open(p, '_blank'), { ok: true });
        if (r && r.ok) { ok = true; break; }
      } catch (e) { wbWarn(e) }
    }
    const failText = '桌面启动失败：没找到启动器（' + launchPaths.join(' / ') + '），请手动双击桌面快捷方式。';
    if (statusEl) statusEl.textContent = ok ? (meta.launchHint || '已调用桌面启动器，等它起来（本机约 1~2 秒），好会自动接上…') : failText;
    if (ok) { if (needsRetry()) autoRetry(); }
    else showMsg(failText);   // 标题行没有状态栏，失败就写到面板中间，别静默
    return ok;
  };

  // 点了桌面启动后：每 2 秒自己重试一次，最多 12 次（约 24 秒）；成功或超时就停，不留定时器
  const stopRetry = () => { if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; } };
  const autoRetry = () => {
    if (disposed || !embedded || retryTimer) return;
    retryLeft = 12;
    const tick = () => {
      retryTimer = null;
      if (disposed || !embedded) return;
      if (retryLeft-- <= 0) { showMsg('等不到 ' + url + ' 起来，点「🔄 刷新」再试，或看桌面那个窗口是不是报错了。'); return; }
      clearCards();
      // 失败时 did-fail-load 会把 webview 摘掉，所以这里可能是"没有 wv"的状态 → 重新挂一个
      if (!wv) mount();
      else { try { wv.reload(); } catch (e) { try { wv.loadURL(url); } catch (e2) { wbWarn(e2) } } }
      retryTimer = setTimeout(tick, 2000);
    };
    retryTimer = setTimeout(tick, 2000);
  };

  const makeBtn = (label, title, cls) => {
    const b = el('button', cls || 'file-refresh', label);
    if (title) b.title = title;
    return b;
  };

  // 内嵌页面的滚动条：guest 是**另一个文档**，工作台的 ::-webkit-scrollbar 管不到它，
  // 默认那条白条在深色面板里特别扎眼 ⇒ 往 guest 里注一层同款深色细条（meta.scrollbar === false 可关）
  const SCROLL_CSS = '::-webkit-scrollbar{width:10px;height:10px}'
    + '::-webkit-scrollbar-track{background:transparent}'
    + '::-webkit-scrollbar-thumb{background:rgba(148,163,184,.42);border-radius:5px;border:2px solid transparent;background-clip:content-box}'
    + '::-webkit-scrollbar-thumb:hover{background:rgba(148,163,184,.62);background-clip:content-box}'
    + '::-webkit-scrollbar-corner{background:transparent}';
  const applyScrollCss = () => {
    if (meta.scrollbar === false || !wv) return;
    try {
      if (typeof wv.insertCSS === 'function') {
        const p = wv.insertCSS(SCROLL_CSS);
        if (p && p.catch) p.catch(() => { /* guest 已销毁 */ });
        return;
      }
      // 老 Electron 没有 insertCSS：退化成往 guest 里塞一个 <style>（带 id，重复注入只留一份）
      if (typeof wv.executeJavaScript === 'function') {
        const p = wv.executeJavaScript('(function(){if(document.getElementById("kun-scrollbar-css"))return;'
          + 'var s=document.createElement("style");s.id="kun-scrollbar-css";s.textContent=' + JSON.stringify(SCROLL_CSS)
          + ';(document.head||document.documentElement).appendChild(s);})()');
        if (p && p.catch) p.catch(() => { /* ignore */ });
      }
    } catch (e) { wbWarn(e) }
  };

  // ---- 挂上 webview（内置模式）----
  const mount = () => {
    if (wv || !url) return;
    hideMsg();
    clearCards();
    wv = document.createElement('webview');
    wv.className = 'embed-wv';
    // partition 必须在首次导航前设好；默认按面板 id 分区，避免和 harness 的会话分区混用。
    // 场景 json 写了 meta.partition 就用它 —— 要和旧的浮动窗口共用登录态时用（SnowLuma 就是这种）。
    wv.setAttribute('partition', meta.partition
      ? String(meta.partition)
      : 'persist:embed-' + pid.replace(/[^A-Za-z0-9_-]/g, '_'));
    // UA 也必须在首次导航前设好（加载后再改要重载才生效）
    const ua = resolveEmbedUA(meta.userAgent);
    if (ua) wv.setAttribute('useragent', ua);
    // 2026-10-19（宿主：B站场景一点开就跳两个 Edge 窗口）——根因：embed 的 webview 开了 allowpopups，
    //   B站页面会 window.open 它自己的内部页（leader-election/iframe.html、Cross Origin Local Storage），
    //   而 main.js 的 setWindowOpenHandler 对非内部 URL 一律 openInSystemBrowser() ⇒ 跑到系统浏览器。
    //   现在**默认不给弹窗**（浏览器不会弹，也不会跳 Edge）；确实需要弹窗的面板，在场景 json 里写 "allowPopups": true。
    if (meta.allowPopups === true) wv.setAttribute('allowpopups', '');
    wv.addEventListener('dom-ready', applyScrollCss);
    // ⚠ 2026-12-01：startBiliTrack / startBiliProbe 的实现随渲染器分区拆分（45fc204）丢失，
    //   当前全仓已无定义。原实现约 120 行（B站「当前视频」同步 + 点击探针），要恢复得一起补回。
    //   在补回之前这里必须 guard —— 直接调用会抛 ReferenceError，把下面 did-finish-load / did-fail-load
    //   那一串监听全带不出去，webview 面板就永远卡在加载态。
    //   走 window.xxx 取：这两个是顶层 function 声明（非模块），定义回来就会自动挂到 window 上。
    var _biliTrack = window.startBiliTrack, _biliProbe = window.startBiliProbe;
    if (typeof _biliTrack === 'function') _biliTrack(wv, meta);   // B站场景「当前视频」同步
    if (typeof _biliProbe === 'function') _biliProbe(wv, meta);   // 临时：点击探针
    wv.addEventListener('did-finish-load', () => { hideMsg(); clearCards(); stopRetry(); applyScrollCss(); });
    wv.addEventListener('did-fail-load', (e) => {
      // -3 = ERR_ABORTED：正常重载/跳转时的取消，不算故障
      if (e && e.errorCode === -3) return;
      if (wv) { try { wv.remove(); } catch (ex) { wbWarn(ex) } wv = null; }
      hideMsg();
      clearCards();
      showFail(e);
    });
    wv.setAttribute('src', url);
    body.appendChild(wv);
  };

  // ---- 摘掉 webview（取消内置模式）----
  const unmount = () => {
    stopRetry();
    if (wv) { try { wv.remove(); } catch (e) { wbWarn(e) } wv = null; }
    clearCards();
    showMsg('已取消内置：这个面板不再加载 ' + url + '（省一份 guest 进程和轮询）。');
  };

  const showFail = (e) => {
    const box = el('div', 'embed-fail');
    box.appendChild(el('div', 'embed-fail-icon', '🔌'));
    box.appendChild(el('div', 'embed-fail-title', '连不上 ' + url));
    box.appendChild(el('div', 'embed-fail-sub', meta.failHint || '确认这个服务在本机跑着，再点「重试」。'));
    if (e && (e.errorDescription || e.errorCode)) {
      box.appendChild(el('div', 'embed-fail-err', String(e.errorDescription || e.errorCode)));
    }
    const status = el('div', 'embed-fail-status', '');
    const row = el('div', 'embed-actions');
    // 本机服务型面板（SnowLuma）失败时多一个「启动」按钮：壳有 start()，别让用户去外面开
    if (meta.startBridge && window.app && window.app.bridge
        && typeof window.app.bridge.snowlumaStart === 'function') {
      const sb = makeBtn(meta.startLabel || '▶ 启动 SnowLuma',
        '让壳把 SnowLuma 拉起来（起不来先看 外壳\\data\\桥接\\snowluma.log）', 'file-refresh embed-btn');
      sb.addEventListener('click', () => {
        sb.disabled = true;
        Promise.resolve(window.app.bridge.snowlumaStart()).then((r) => {
          if (r && r.ok) {
            status.textContent = r.starting ? '正在启动…（1~2 秒后自动重试）' : '已在运行，正在重试…';
            autoRetry();
          } else {
            status.textContent = '启动失败：' + ((r && r.error) || '未知原因');
          }
        }).catch((e) => {
          status.textContent = '启动失败：' + String((e && e.message) || e);
        }).then(() => { sb.disabled = false; });
      });
      row.appendChild(sb);
    }
    if (launchPaths.length) {
      const lb = makeBtn(meta.launchLabel || '🖥 桌面启动', '按场景 json 里配的启动器把桌面程序拉起来', 'file-refresh embed-btn');
      lb.addEventListener('click', () => launch(status));
      row.appendChild(lb);
    }
    const retry = makeBtn('🔄 重试', '再连一次', 'file-refresh embed-btn');
    retry.addEventListener('click', () => {
      hideMsg();
      clearCards();
      mount();
    });
    row.appendChild(retry);
    box.appendChild(row);
    box.appendChild(status);
    body.appendChild(box);
  };

  const showOff = () => {
    clearCards();
    hideMsg();
    const box = el('div', 'embed-off');
    box.appendChild(el('div', 'embed-off-icon', '⏏️'));
    box.appendChild(el('div', 'embed-off-title', '已取消内置'));
    box.appendChild(el('div', 'embed-off-sub', meta.offHint
      || '这个面板不再内嵌页面（省一份 guest 进程和它的轮询）。要在这里看就点「🔗 内置」切回来；桌面那个窗口不受影响。'));
    const status = el('div', 'embed-fail-status', '');
    const row = el('div', 'embed-actions');
    if (launchPaths.length) {
      const lb = makeBtn(meta.launchLabel || '🖥 桌面启动', '按场景 json 里配的启动器把桌面程序拉起来', 'file-refresh embed-btn');
      lb.addEventListener('click', () => launch(status));
      row.appendChild(lb);
    }
    const openBtn = makeBtn('🌐 浏览器打开', '在系统浏览器打开（要放大时用）', 'file-refresh embed-btn');
    openBtn.addEventListener('click', () => { if (A && A.openPath) A.openPath(url); else window.open(url, '_blank'); });
    row.appendChild(openBtn);
    const backBtn = makeBtn('🔗 内置', '把这个页面嵌回面板', 'file-refresh embed-btn');
    backBtn.addEventListener('click', () => setEmbedded(true));
    row.appendChild(backBtn);
    box.appendChild(row);
    box.appendChild(status);
    body.appendChild(box);
  };

  const setEmbedded = (on) => {
    embedded = !!on;
    remember(embedded);
    if (toggleBtn) {
      toggleBtn.textContent = embedded ? '⛔ 取消内置' : '🔗 内置';
      toggleBtn.title = embedded ? '不再把这个页面嵌在面板里（省资源，随时可切回）' : '把这个页面嵌回面板';
      toggleBtn.classList.toggle('embed-toggle-off', !embedded);
    }
    if (reloadBtn) reloadBtn.style.display = embedded ? '' : 'none';
    if (embedded) { hideMsg(); mount(); } else { unmount(); showOff(); }
  };

  // ---- 标题行按钮：桌面启动 · 内置开关 · 刷新 · 浏览器打开 ----
  let toggleBtn = null;
  let reloadBtn = null;
  if (head) {
    const acts = el('div', 'file-head-acts');
    if (launchPaths.length) {
      const launchBtn = makeBtn(meta.launchLabel || '🖥 桌面启动', '把桌面那个程序拉起来（等价双击桌面快捷方式）');
      launchBtn.addEventListener('click', () => launch(null));
      acts.appendChild(launchBtn);
    }
    if (meta.embedToggle !== false) {
      toggleBtn = makeBtn('⛔ 取消内置', '');
      toggleBtn.addEventListener('click', () => setEmbedded(!embedded));
      acts.appendChild(toggleBtn);
    }
    reloadBtn = makeBtn('🔄 刷新', '重新加载这个页面');
    reloadBtn.addEventListener('click', () => {
      if (!wv) { mount(); return; }
      retryLeft = 0;
      stopRetry();
      try { wv.reload(); } catch (e) { wbWarn(e) }
    });
    acts.appendChild(reloadBtn);
    const openBtn = makeBtn('🌐 浏览器打开', '在系统浏览器打开（要放大、要登录时用）');
    openBtn.addEventListener('click', () => {
      if (A && A.openPath) A.openPath(url);
      else window.open(url, '_blank');
    });
    acts.appendChild(openBtn);
    head.appendChild(acts);
  }

  const start = () => {
    if (!url) { showMsg('这个面板没有配置 url。'); return; }
    // @site: 前缀（2026-11-18）：场景 json 不写死端口，@site:/<路径> → http://127.0.0.1:<SITE_PORT>/<路径>
    if (url.indexOf('@site:') === 0) {
      if (urlResolving) return;
      if (!(window.app && typeof window.app.siteBase === 'function')) {
        showMsg('壳太旧：不认识 @site: 前缀（缺 siteBase）。');
        return;
      }
      urlResolving = true;
      Promise.resolve(window.app.siteBase()).then(function (base) {
        urlResolving = false;
        if (disposed) return;
        url = String(base || '').replace(/\/+$/, '') + url.slice(6);
        setEmbedded(embedded);
      }).catch(function (e) {
        urlResolving = false;
        if (!disposed) showMsg('拿不到本地服务地址：' + String((e && e.message) || e));
      });
      return;
    }
    setEmbedded(embedded);   // 按记下来的状态进入：内置 or 取消内置
  };

  // 本机服务（SnowLuma）：端口来自 外壳\data\桥接.json，不能写死在场景 json 里。
  // 先向壳问一次 status 里的真实 url，拿到再挂 webview —— 否则会先用兜底端口加载一次（白报错）。
  const B = window.app && window.app.bridge;
  if (meta.bridgeUrl && B && typeof B.snowlumaStatus === 'function') {
    Promise.resolve(B.snowlumaStatus()).then(function (r) {
      if (r && r.url) url = String(r.url);
      start();
    }).catch(function (e) { wbWarn(e); start(); });
  } else {
    start();
  }

  // 2026-11-18 场景暂存：切走该场景只是隐藏面板（webview 还活着）⇒ 主动暂停页面里的视频，
  // 避免隐藏场景继续出声/占带宽。切回不自动续播（要不要继续由用户点播放器决定）。
  const onSceneOff = (ev) => {
    try {
      if (!ev || !ev.detail || String(ev.detail.sceneId) !== String(meta.scenario || '')) return;
      if (wv && typeof wv.executeJavaScript === 'function') {
        Promise.resolve(wv.executeJavaScript(
          '(function(){try{var v=document.querySelectorAll("video");for(var i=0;i<v.length;i++){try{v[i].pause()}catch(e){}}return "ok"}catch(e){return "err"}})()'
        )).catch(function () { /* guest 已销毁就算了 */ });
      }
    } catch (e) { wbWarn(e) }
  };
  window.addEventListener('wb:scene-deactivate', onSceneOff);

  return () => {
    disposed = true;
    stopRetry();
    window.removeEventListener('wb:scene-deactivate', onSceneOff);
  };
};

// ============ SnowLuma 桥接控制台弹窗（2026-11-25：从社交常驻面板 sl-console 收进设置工具条） ============
// ① 顶部一行给「控制台账号 / 密码」+ 一键复制：密码取这次启动日志抓到的 credentials，退回配置里的 bootstrapPassword；
// ② 体里复用 renderers.embed：同一个 persist:webai-snowluma 分区 ⇒ 与旧的浮动窗口共用登录态，不用重新登录；
// ③ 关掉弹窗即 dispose，webview 随弹窗一起销毁，不留 guest 进程与轮询。
window.openSnowLumaConsole = function () {
  var old = document.getElementById('sl-modal');
  if (old && old.parentNode) old.parentNode.removeChild(old);
  function mk(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function toast(msg, bad, ms) { try { if (window.__tbsToast) window.__tbsToast(msg, !!bad, ms || (bad ? 8000 : 4000)); } catch (e) { wbWarn(e) } }

  // 1. 骨架：头（标题 / 关闭）+ 凭据行 + 体（网页）
  var mask = mk('div', 'psed-mask'); mask.id = 'sl-modal';
  var dlg = mk('div', 'psed-dlg cfg-dlg sl-modal');
  var head = mk('div', 'cfg-head');
  var hw = mk('div', 'cfg-hw');
  hw.appendChild(mk('div', 'cfg-title', 'SnowLuma 桥接控制台'));
  hw.appendChild(mk('div', 'cfg-sub', '本机 5099 · QQ 个人号控制台（注入 / OneBot / 进程页）；默认接哪个号在「设置 → QQ」'));
  var x = mk('button', 'cfg-x', '✕'); x.type = 'button'; x.title = '关闭（Esc）';
  head.appendChild(hw); head.appendChild(x);
  dlg.appendChild(head);

  // 2. 凭据行：账号固定 admin；密码只读展示，一键复制
  var top = mk('div', 'sl-top');
  var cred = mk('div', 'sl-cred');
  cred.appendChild(mk('span', 'sl-cred-k', '控制台登录'));
  cred.appendChild(mk('span', 'sl-cred-u', 'admin'));
  var pwd = mk('input', 'sl-cred-pwd');
  pwd.type = 'text'; pwd.readOnly = true; pwd.spellcheck = false; pwd.value = '';
  pwd.placeholder = '读密码中…';
  pwd.title = '5099 控制台的登录密码：复制后粘到网页登录框（自己改过控制台密码就填自己那个）';
  cred.appendChild(pwd);
  var copyBtn = mk('button', 'cfg-btn', '复制密码'); copyBtn.type = 'button';
  copyBtn.title = '把控制台密码复制到剪贴板';
  cred.appendChild(copyBtn);
  top.appendChild(cred);
  var bar = mk('div', 'sl-acts');   // 交给 embed 渲染器放「刷新 / 浏览器打开」
  top.appendChild(bar);
  dlg.appendChild(top);

  var body = mk('div', 'sl-modal-body');
  dlg.appendChild(body);
  mask.appendChild(dlg);

  // 3. 读凭据：credentials 是这次启动抓到的；没抓到就用配置里的 bootstrapPassword
  var api = window.app && window.app.bridge;
  function fillCred() {
    if (!api || typeof api.snowlumaStatus !== 'function') { pwd.placeholder = '桥接接口没接上：重启一次工作台'; return; }
    Promise.resolve(api.snowlumaStatus()).then(function (r) {
      var c = (r && r.credentials) || {};
      var v = String(c.password || (r && r.passwordHint) || '');
      if (v) { pwd.value = v; pwd.placeholder = ''; }
      else { pwd.placeholder = '没读到：先点「▶ 启动 SnowLuma」，或到 外壳\\data\\桥接.json 写 bootstrapPassword'; }
    }).catch(function (e) { wbWarn(e); pwd.placeholder = '读密码失败：' + String((e && e.message) || e); });
  }
  fillCred();

  copyBtn.addEventListener('click', function () {
    var v = pwd.value;
    if (!v) { toast('没有可复制的密码：先让 SnowLuma 起来一次', true); return; }
    try {
      Promise.resolve(navigator.clipboard.writeText(v)).then(function () {
        toast('已复制控制台密码（粘到网页登录框即可）', false, 3000);
      }).catch(function () { pwd.select(); toast('复制被拒：密码已选中，按 Ctrl+C', true, 6000); });
    } catch (e) { wbWarn(e); pwd.select(); toast('复制失败：密码已选中，按 Ctrl+C', true, 6000); }
  });

  // 4. 网页：复用 embed（partition 与旧浮动窗口一致 ⇒ 登录态共用）
  var dispose = null;
  try {
    var render = renderers.embed;
    if (typeof render === 'function') {
      dispose = render(body, {
        id: 'sl-console',
        url: 'http://127.0.0.1:5099/',
        bridgeUrl: true,
        partition: 'persist:webai-snowluma',
        startBridge: true,
        embedToggle: false,
        failHint: 'SnowLuma 还没起来或还在启动：点「▶ 启动 SnowLuma」让壳拉起来，再点「🔄 重试」。日志在 外壳\\data\\桥接\\snowluma.log。'
      }, bar) || null;
    } else {
      body.appendChild(mk('div', 'embed-msg', 'embed 渲染器没注册：重启一次工作台。'));
    }
  } catch (e) { wbWarn(e) }

  function close() {
    try { if (typeof dispose === 'function') dispose(); } catch (e) { wbWarn(e) }
    document.removeEventListener('keydown', onKey);
    if (mask.parentNode) mask.parentNode.removeChild(mask);
  }
  function onKey(ev) { if (ev.key === 'Escape' || ev.keyCode === 27) { ev.stopPropagation(); close(); } }
  x.addEventListener('click', close);
  mask.addEventListener('mousedown', function (ev) { if (ev.target === mask) close(); });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(mask);
  return true;
};
