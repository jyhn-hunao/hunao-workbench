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

// ============ links：跨模块设置入口面板（2026-11-24）============
// 人格场景用它当「人格与表达」首页：首屏一张人格控制台头卡 + 两列入口卡片。
// 只做导航，不改任何数据；整张卡片可点，但卡内始终保留「打开设置」文字，不靠图标 / 右键 / 长弹层。
// 面板 meta：items = [{ title, desc, open, icon?, tag?, tone?, featured?, hint? }]
//           hero = { eyebrow?, title?, intro?, icon?, countLabel? }
//           footer = { text, label, scene } 可选。
renderers.links = function (body, meta) {
  body.classList.add('links-panel');
  function toast(msg, bad) {
    try {
      if (typeof window.__tbsToast === 'function') window.__tbsToast(msg, !!bad, bad ? 8000 : 3000);
    } catch (e) { wbWarn(e); }
  }
  function mk(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }
  function iconNode(name, seed) {
    var lib = window.WB_SCENE_ICONS;
    if (name && lib && typeof lib.dir === 'string') {
      var img = mk('img', 'links-card-ic-img');
      img.src = lib.dir + String(name) + '.svg';
      img.alt = '';
      img.draggable = false;
      return img;
    }
    return mk('span', 'links-card-ic-fb', ('0' + (Number(seed) + 1)).slice(-2));
  }

  // 1. 人格控制台头卡（可选）：把「五个入口各管一件事」讲清楚，而不是直接甩一排按钮
  var items = Array.isArray(meta.items) ? meta.items : [];
  var hero = meta.hero;
  if (hero && (hero.eyebrow || hero.title || hero.intro)) {
    var h = mk('div', 'links-hero');
    var mark = mk('div', 'links-hero-mark');
    mark.appendChild(iconNode(hero.icon || 'sparkles', 0));
    h.appendChild(mark);
    var htx = mk('div', 'links-hero-tx');
    if (hero.eyebrow) htx.appendChild(mk('div', 'links-hero-kicker', hero.eyebrow));
    if (hero.title) htx.appendChild(mk('div', 'links-hero-title', hero.title));
    if (hero.intro) htx.appendChild(mk('div', 'links-hero-intro', hero.intro));
    h.appendChild(htx);
    if (items.length) h.appendChild(mk('div', 'links-hero-count', hero.countLabel || (items.length + ' 个入口')));
    body.appendChild(h);
  }

  // 2. 入口卡片：首张（featured）通栏，其余两列；整卡可点，卡内保留「打开设置 →」
  var list = mk('div', 'links-list');
  body.appendChild(list);
  items.forEach(function (it, idx) {
    if (!it || !it.title) return;
    var name = String(it.title);
    var tone = ['accent', 'ok', 'warn', 'muted'].indexOf(String(it.tone || '')) >= 0 ? String(it.tone) : 'accent';
    var card = mk('button', 'links-card links-tone-' + tone + (it.featured ? ' is-feature' : ''));
    card.type = 'button';
    var full = it.desc ? name + '：' + String(it.desc) : name;
    card.title = full + (it.hint ? '（' + String(it.hint) + '）' : '');
    card.setAttribute('aria-label', full);

    var top = mk('div', 'links-card-top');
    var ic = mk('span', 'links-card-ic');
    ic.appendChild(iconNode(it.icon, idx));
    top.appendChild(ic);
    var tt = mk('div', 'links-card-tt');
    var line = mk('div', 'links-card-titleline');
    line.appendChild(mk('div', 'links-card-name', name));
    if (it.tag) line.appendChild(mk('span', 'links-tag', String(it.tag)));
    tt.appendChild(line);
    top.appendChild(tt);
    card.appendChild(top);

    if (it.desc) card.appendChild(mk('div', 'links-card-desc', it.desc));
    var foot = mk('div', 'links-card-foot');
    foot.appendChild(mk('span', 'links-card-cta', it.cta || '打开设置'));
    foot.appendChild(mk('span', 'links-card-arrow', '→'));
    card.appendChild(foot);

    card.addEventListener('click', function () {
      // open 可以写 window 上的函数名，也可以写 scene-cfg:<场景>[:<项>] 路由（同一个弹窗带参数）
      var fn = window.__cfgCall ? window.__cfgCall(it.open) : (it.open ? window[it.open] : null);
      if (typeof fn !== 'function') {
        toast('「' + name + '」入口还没接上：重启一次工作台（renderer 是旧的）', true);
        return;
      }
      card.disabled = true;
      var p;
      try { p = Promise.resolve(fn()); } catch (e) {
        card.disabled = false;
        toast('打开「' + name + '」失败：' + String((e && e.message) || e), true);
        return;
      }
      p.then(function () { card.disabled = false; })
        .catch(function (e) {
          card.disabled = false;
          toast('打开「' + name + '」失败：' + String((e && e.message) || e), true);
        });
    });
    list.appendChild(card);
  });
  if (!items.length) list.appendChild(mk('div', 'ch-empty', '这个面板没有配置入口。'));

  // 3. 兜底指引：跨场景入口只给一条文字按钮，不自动跳转
  var f = meta.footer;
  if (f && f.text) {
    var foot = mk('div', 'links-foot');
    foot.appendChild(mk('div', 'links-foot-tx', f.text));
    if (f.scene) {
      var go = mk('button', 'links-go', f.label || '去看看');
      go.type = 'button';
      go.title = '切到「' + String(f.scene) + '」场景';
      go.addEventListener('click', function () {
        try {
          if (window.app && window.app.win && typeof window.app.win.openScene === 'function') {
            window.app.win.openScene(String(f.scene));
            return;
          }
        } catch (e) { wbWarn(e); }
        toast('切场景没接上：从左边场景栏点「' + String(f.scene) + '」', true);
      });
      foot.appendChild(go);
    }
    body.appendChild(foot);
  }
};

// ============ embed：把"本机自带的网页工具"整页内嵌进面板（<webview>） ============
// 首个用户：视频工作流 窗口1 = ComfyUI 控制台（http://127.0.0.1:8189/，bridge.py 起的本地页面）。
// 为什么用 <webview> 而不是 iframe：与 harness / 官网预览一致，guest view 独立进程更稳，
// 且能带自己的 partition（一板一分区），不和引擎面板串味。
//
// 配置（都在场景 json 的面板对象里，全是选填、缺省即"没有这个按钮"）：
//   meta.url          必填，要内嵌的页面
//   meta.failHint     连不上时卡片里的一句话排查提示
//   meta.launchPath   桌面启动器的路径（快捷方式/exe）：点「🖥 桌面启动」就用宿主能力打开它
//   meta.launchLabel  桌面启动按钮文字（默认「🖥 桌面启动」）
//   meta.launchHint   点完桌面启动后卡片里显示的那句话
//   meta.embedToggle  false = 不显示「内置/取消内置」按钮（默认显示）
//   meta.offHint      「取消内置」后卡片里的说明（默认一句通用说明）
// 为什么桌面启动不用新开 IPC：宿主通用能力 app:open-path 走 shell.openPath（= ShellExecute），
// 传桌面 .lnk 就等价于双击快捷方式，所以这条路不用重启 GUI 就能加。
//
// 「内置 / 取消内置」（2026-09-20 加，用户要求"比较灵活"）：取消内置 = 把 <webview> 真的摘掉
// （不是隐藏）——不再有 guest 进程、也不会有第二份轮询；选择记在 localStorage，⟳/切场景都记得住。
// （resolveEmbedUA 已挪到文件顶部共享区：内嵌页 UA 归 social 组，但「程序开发/网页预览」
//   那几个面板也要用，留在 links 块里会被 social 分区整块带走。）

// ==========================================================================================
// 2026-10-19 22:5x（宿主：「左边点开视频，右边直接说『总结这个』就行」· dg-dsh 派单）
//   当前视频同步：只在 **B站场景的 embed 面板** 上，每 1.5s 看一次 webview 的 URL，
//   抽 BV 号 + document.title，写到 `引擎\场景项目信息\B站\当前视频.json`（AI 侧已约定读它）。
//   ⛔ 不动 src / 不 reload / 不往页面里注入；⛔ 只在内容变化时写盘；⛔ 只认 life 场景。
//   ⛔ 失败一律静默（同步挂了绝不影响看视频）。
// ==========================================================================================
function startBiliTrack(wv, meta) {
  try {
    var scene = String((meta && meta.scenario) || '');
    if (scene !== 'life') return;                        // 别的场景嵌网页一律不装
    if (window.__biliTrack && window.__biliTrack.stop) window.__biliTrack.stop();   // 幂等：只跑一个
    var OUT = ((window.app && window.app.paths && window.app.paths.memRoot) || '') + '\\生活\\当前视频.json';
    var last = '', timer = null, alive = true, seenInDoc = false;
    function iso() {
      var d = new Date();
      var off = -d.getTimezoneOffset(), oh = Math.floor(Math.abs(off) / 60), om = Math.abs(off) % 60;
      var p = function (n) { return (n < 10 ? '0' : '') + n; };
      return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' +
        p(d.getMinutes()) + ':' + p(d.getSeconds()) + (off >= 0 ? '+' : '-') + p(oh) + ':' + p(om);
    }
    function write(bv, url, title) {
      if (!url) return;                                       // webview 还没就绪 ⇒ 不写（免得刷一堆空记录）
      // ⚠ 2026-10-19 自查修的 bug：原来拿**整个 JSON**（含 at）比 ⇒ 每轮都不同 ⇒ 一直在刷盘。
      //   现在只比 bv+url+title；at 只记"这次写入的时间"。
      var key = String(bv) + '|' + url + '|' + String(title || '');
      if (key === last) return;
      var txt = JSON.stringify({ bv: bv, url: url, title: String(title || ''), at: iso() });
      // （内容没变已在上面按 key 拦掉；这句保留只为兼容旧注释，不会命中）
      last = key;
      try {
        if (window.app && window.app.file && window.app.file.write) {
          Promise.resolve(window.app.file.write(OUT, txt + '\n')).catch(function () { /* 静默 */ });
        }
      } catch (e) { wbWarn(e) }
    }
    function stop() { alive = false; if (timer) { clearInterval(timer); timer = null; } window.__biliTrack = null; }
    function tick() {
      if (!alive) return;
      var inDoc = document.body.contains(wv);
      if (inDoc) seenInDoc = true;                                  // 挂上过一次才算“活过”
      else if (seenInDoc) { stop(); return; }                       // 曾经挂上 → 现在没了 ⇒ 面板销毁/场景切走
      else return;                                                 // 还没挂上 ⇒ 先等（别把自己判死）
      var url = '';
      try { url = (wv.getURL && wv.getURL()) || ''; } catch (e) { url = ''; }
      if (!url) return;
      var m = /\/video\/(BV[0-9A-Za-z]+)/.exec(url);
      var bv = m ? m[1] : null;
      var done = function (t) { if (alive) write(bv, url, t); };
      // 2026-10-19 自查修：原来首页直接 done('') 不取 title ⇒ 文件里 title 永远是空串。
      //   现在统一走下面的"取 title"路径（bv=null 也照样取，契约里两态都有 title）。
      try {
        Promise.resolve(wv.executeJavaScript('document.title')).then(function (t) { done(t); }).catch(function () { done(''); });
      } catch (e) { done(''); }
    }
    timer = setInterval(tick, 1500);
    window.__biliTrack = { stop: stop, at: Date.now(), out: OUT };
    // 2026-10-19 23:4x（宿主：打字/滚动/选中都行，就是点了不跳转）——**换方式**：不依赖弹窗策略，
    //   直接在页面里接管"新窗口链接"：点 a[target=_blank] ⇒ 当前页面打开（location.href）。幂等、失败静默。
    var LINKFIX = '(function(){try{if(window.__dshLinkFix)return "ok";window.__dshLinkFix=1;'
      + 'document.addEventListener("click",function(e){try{'
      + 'var a=e.target&&e.target.closest?e.target.closest("a[href]"):null;if(!a)return;'
      + 'var h=a.getAttribute("href")||"";'
      + 'if(!h||h==="#"||h.indexOf("javascript:")===0||h.indexOf("#")===0)return;'
      + 'if(a.target==="_blank"||!a.target){e.preventDefault();location.href=a.href;}'
      + '}catch(_){}},true);return "ok";}catch(e){return "err";}})()';
    function installLinkFix() {
      try { Promise.resolve(wv.executeJavaScript(LINKFIX)).catch(function () {}); } catch (e) { wbWarn(e) }
    }
    try { wv.addEventListener('did-finish-load', function () { installLinkFix(); }); } catch (e) { wbWarn(e) }
    installLinkFix();
    tick();
    if (window.console) console.log('[biliTrack] 已启动 ⇒ ' + OUT);
  } catch (e) { wbWarn(e) }
}

// ==========================================================================================
// 2026-10-19 23:2x（bv-ai 派单）—— 临时点击探针，用来判断"点击到底进没进 guest"
//   写到 `引擎\场景项目信息\B站\_点击探针.json`（⚠ 临时文件，定位完就删；不污染 AI 认的 当前视频.json）
//   采：① guest 内的 document 级 click 计数与最近一次 target ② a[target=_blank] 数量
//       ③ 屏幕中心点 elementFromPoint（guest 内）④ 同一位置在**宿主页面**里的 elementFromPoint（看有没有东西盖住 webview）
// ==========================================================================================
function startBiliProbe(wv, meta) {
  try {
    if (String((meta && meta.scenario) || '') !== 'life') return;
    if (window.__biliProbe && window.__biliProbe.stop) window.__biliProbe.stop();
    var OUT = ((window.app && window.app.paths && window.app.paths.memRoot) || '') + '\\生活\\_点击探针.json';
    var last = '', timer = null, alive = true, seen = false, injected = false;
    var INJECT = '(function(){try{if(window.__dshProbe)return "exists";window.__dshProbe={n:0,last:""};'
      + 'document.addEventListener("click",function(e){try{window.__dshProbe.n++;var el=e.target||{};'
      + 'var t=(el.tagName||"?")+"#"+(el.id||"")+"."+String(el.className||"");window.__dshProbe.last=t.slice(0,140);}catch(_){}} ,true);'
      + 'return "ok";}catch(e){return "err:"+String(e&&e.message||e);}})()';
    var READ = '(function(){try{var p=window.__dshProbe||{};'
      + 'var a=document.querySelectorAll("a[target=_blank]").length;'
      + 'var el=null;try{el=document.elementFromPoint((innerWidth||800)/2,(innerHeight||600)/2);}catch(_){}'
      + 'var mid=el?((el.tagName||"?")+"#"+(el.id||"")+"."+String(el.className||"")):"";'
      + 'return JSON.stringify({clicks:p.n||0,last:p.last||"",ab:a,mid:mid.slice(0,140)});'
      + '}catch(e){return JSON.stringify({err:String(e&&e.message||e)});}})()';
    function stop() { alive = false; if (timer) { clearInterval(timer); timer = null; } window.__biliProbe = null; }
    function tick() {
      if (!alive) return;
      var inDoc = document.body.contains(wv);
      if (inDoc) seen = true; else if (seen) { stop(); return; } else return;
      if (!injected) { injected = true; try { Promise.resolve(wv.executeJavaScript(INJECT)).catch(function () {}); } catch (e) { wbWarn(e) } }
      var r = null;
      try { r = wv.getBoundingClientRect(); } catch (e) { r = null; }
      var top = '', rect = '';
      if (r && r.width > 8 && r.height > 8) {
        rect = Math.round(r.left) + ',' + Math.round(r.top) + ',' + Math.round(r.width) + 'x' + Math.round(r.height);
        try {
          var he = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          top = he ? (String(he.tagName || '?').toLowerCase() + '#' + (he.id || '') + '.' + String(he.className || '')) : '';
        } catch (e) { top = 'err'; }
      }
      try {
        Promise.resolve(wv.executeJavaScript(READ)).then(function (s) {
          var g = {};
          try { g = JSON.parse(String(s || '{}')); } catch (e) { g = { parse: 'fail' }; }
          var obj = { at: Date.now(), clicks: g.clicks || 0, last: g.last || '', ab: g.ab, mid: g.mid || '',
                      hostTop: top, rect: rect, pe: (wv.style.pointerEvents || '(none-set)'), op: (wv.style.opacity || '(none-set)') };
          var txt = JSON.stringify(obj);
          if (txt !== last) {
            last = txt;
            try { if (window.app && window.app.file && window.app.file.write) Promise.resolve(window.app.file.write(OUT, txt + '\n')).catch(function () {}); } catch (e) { wbWarn(e) }
          }
        }).catch(function () {});
      } catch (e) { wbWarn(e) }
    }
    timer = setInterval(tick, 1500);
    window.__biliProbe = { stop: stop, out: OUT };
    tick();
  } catch (e) { wbWarn(e) }
}

// ==========================================================================================
// 2026-10-19 23:2x（宿主：启动动画要可选）—— 外壳侧"播放层"
//   ① 启动时读 <盘根>:\DSH\外壳\data\boot-animation.json 的 id ⇒ 给 #boot-overlay 加 data-anim
//      （文件不存在/坏了 ⇒ 一律回落 classic，⛔ 绝不让启动失败）
//   ② window.__bootPreview(id)：把 overlay 亮出来按 id 播一遍，1.8 秒后收起（给插件点选用）
//   ⛔ 不碰 boot 逻辑（__bootPaint / __bootFinish / 超时 / 重试全在 renderer.js，一个字没动）
// ==========================================================================================
(function bootAnimRegistry() {
  var CFG = ((window.app && window.app.paths && window.app.paths.bootCfg) || '');
  // 2026-10-20（宿主：把片头视频做成启动动画）—— 视频铺满 overlay（muted 自动播放才允许），
  //   其余（底部光带/百分比/立即进入）由 CSS 叠在上面；只在 id=video 时挂，别的动画会把它摘掉。
  function ensureBootVideo(id) {
    try {
      var ov = document.getElementById('boot-overlay');
      if (!ov) return;
      var v = ov.querySelector('.boot-video');
      // 2026-11-13：两个问题一起修
      //   ① 720p 版（boot-video-720p.mp4）从来没被引用，白占 2.4MB ⇒ 已从 assets 删除，只留 4K 主片
      //   ② slogan 片（boot-video-slogan.mp4）本仓不随包分发 ⇒ 配成该 id 时视频 404、overlay 黑屏到超时。
      //      这里挂 onerror：加载失败就把 video 摘掉，让 CSS 动画接管，绝不黑屏。
      var VID_SRC = {
        video: '../renderer/assets/boot-video.mp4',
        slogan: '../renderer/assets/boot-video-slogan.mp4'   // 本机若自行放入该文件即可用；缺失时自动回退 CSS 动画
      };
      var want = VID_SRC[id] || '';
      if (!want) { if (v) v.remove(); return; }
      if (v && v.getAttribute('data-anim-src') === want) { try { v.currentTime = 0; v.play(); } catch (e) { wbWarn(e) } return; }
      if (v) { try { v.remove(); } catch (e) { wbWarn(e) } v = null; }
      var el2 = document.createElement('video');
      el2.className = 'boot-video';
      el2.setAttribute('data-anim-src', want);
      el2.src = want;
      el2.autoplay = true; el2.muted = true; el2.playsInline = true;
      el2.setAttribute('muted', '');
      el2.setAttribute('playsinline', '');
      el2.addEventListener('error', function (ev) {
        try { el2.remove() } catch (e) { wbWarn(e) }
        if (window.__wbWarn) window.__wbWarn(ev, 'boot-video:' + id)
        else if (window.console) window.console.warn('[boot] 启动片加载失败，回退 CSS 动画：' + want)
      })
      ov.insertBefore(el2, ov.firstChild);
      try { el2.play(); } catch (e) { wbWarn(e) }
    } catch (e) { wbWarn(e) }
  }
  // 2026-10-21（宿主：ideal 只有一屏太单一）—— 新动画 ideal2「星火 · 钢铁 · 理想」三幕轮播。
  //   画在 overlay 上（不进 .boot-card，免得跟进度条的 flex 布局打架）；id 不是 ideal2 就把这块摘掉。
  var BA_HTML = [
    '<div class="ba-act ba1">',
    '  <div class="ba-emblem"></div>',
    '  <div class="ba-spark s1"></div><div class="ba-spark s2"></div><div class="ba-spark s3"></div>',
    '  <div class="ba-spark s4"></div><div class="ba-spark s5"></div><div class="ba-spark s6"></div>',
    '  <div class="ba-quote">为理想而奋斗</div>',
    '  <div class="ba-sub">星星之火，可以燎原</div>',
    '</div>',
    '<div class="ba-act ba2">',
    '  <div class="ba-cam">',
    '    <div class="ba-flagStage">',
    '      <div class="ba-flag">',
    '        <div class="ba-strips"></div>',
    '        <div class="ba-shade"></div>',
    '        <svg class="ba-sketch" viewBox="0 0 480 320" fill="none" stroke="#ffd9a9" stroke-width="2.6" stroke-linejoin="round" aria-hidden="true">',
    '          <rect class="ba-draw" x="2" y="2" width="476" height="316" stroke-dasharray="1590" stroke-dashoffset="1590"/>',
    '          <polygon class="ba-draw d2" points="80.0,32.0 90.8,65.2 125.7,65.2 97.4,85.7 108.2,118.8 80.0,98.3 51.8,118.8 62.6,85.7 34.3,65.2 69.2,65.2" stroke-dasharray="330" stroke-dashoffset="330"/>',
    '          <polygon class="ba-draw d3" points="146.3,40.2 153.9,31.5 147.9,21.5 158.6,26.0 166.3,17.3 165.2,28.9 175.9,33.4 164.6,36.0 163.6,47.6 157.6,37.6" stroke-dasharray="120" stroke-dashoffset="120"/>',
    '          <polygon class="ba-draw d3" points="176.2,66.3 186.6,61.1 185.0,49.6 193.0,58.0 203.5,52.9 198.1,63.1 206.1,71.5 194.7,69.5 189.3,79.8 187.6,68.3" stroke-dasharray="120" stroke-dashoffset="120"/>',
    '          <polygon class="ba-draw d3" points="176.6,107.6 188.2,107.2 191.4,96.0 195.4,106.9 207.0,106.5 197.9,113.7 201.9,124.6 192.2,118.1 183.1,125.3 186.3,114.1" stroke-dasharray="120" stroke-dashoffset="120"/>',
    '          <polygon class="ba-draw d3" points="147.5,134.0 158.4,138.1 165.6,129.0 165.1,140.6 176.0,144.7 164.8,147.8 164.2,159.4 157.8,149.7 146.6,152.8 153.9,143.7" stroke-dasharray="120" stroke-dashoffset="120"/>',
    '        </svg>',
    '      </div>',
    '    </div>',
    '  </div>',
    '  <div class="ba-call">中华人民共和国万岁</div>',
    '  <div class="ba-sub">一九四九年 · 十月一日</div>',
    '</div>'
  ].join('');
  // ⚠ 动画 DOM 有版本号：改了 BA_HTML 就把 ART_VER 一起改，⟳ 热更新时才能把**旧 DOM** 换掉。
  //   （踩过的坑：只加"有就跳过"的幂等判断 ⇒ 热更新后页面上还是上一版的三幕，新旧文案叠在一起。）
  var ART_VER = '2026-10-21-i';
  // 2026-10-21 宿主：「随风飘要做得像真的」—— 旗帜改成 **40 条竖条**，每条只做上下位移、
  //   相位依次错开、振幅从旗杆那头（1px）到旗尾（13px）递增 ⇒ 看起来像布料在风里行走的波。
  //   这里的 SVG 只用来给每条当背景图（480×320 的旗面），条纹靠 background-position 切。
  var BA_FLAG_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 320">'
    + '<rect width="480" height="320" fill="#e21b1b"/>'
    + '<polygon points="80.0,32.0 90.8,65.2 125.7,65.2 97.4,85.7 108.2,118.8 80.0,98.3 51.8,118.8 62.6,85.7 34.3,65.2 69.2,65.2" fill="#ffde00"/>'
    + '<polygon points="146.3,40.2 153.9,31.5 147.9,21.5 158.6,26.0 166.3,17.3 165.2,28.9 175.9,33.4 164.6,36.0 163.6,47.6 157.6,37.6" fill="#ffde00"/>'
    + '<polygon points="176.2,66.3 186.6,61.1 185.0,49.6 193.0,58.0 203.5,52.9 198.1,63.1 206.1,71.5 194.7,69.5 189.3,79.8 187.6,68.3" fill="#ffde00"/>'
    + '<polygon points="176.6,107.6 188.2,107.2 191.4,96.0 195.4,106.9 207.0,106.5 197.9,113.7 201.9,124.6 192.2,118.1 183.1,125.3 186.3,114.1" fill="#ffde00"/>'
    + '<polygon points="147.5,134.0 158.4,138.1 165.6,129.0 165.1,140.6 176.0,144.7 164.8,147.8 164.2,159.4 157.8,149.7 146.6,152.8 153.9,143.7" fill="#ffde00"/>'
    + '</svg>';
  function buildFlagStrips(root) {
    try {
      var box = root && root.querySelector ? root.querySelector('.ba-strips') : null;
      if (!box || box.getAttribute('data-built') === '1') return;
      var uri = 'data:image/svg+xml;base64,' + btoa(BA_FLAG_SVG);   // 纯 ASCII，btoa 安全
      // 2026-10-21：旗面放大到 640×427 ⇒ 80 条 × 8px、振幅 1~17px（越靠旗尾甩得越大，才有"挥舞"感）
      var N = 80, STEP = 8, parts = [];
      for (var i = 0; i < N; i++) {
        var amp = (1 + 21 * i / (N - 1)).toFixed(1);
        parts.push('<div class="ba-strip" style="left:' + (i * STEP) + 'px;'
          // 竖条是 top:-20 / 高度 +40（上下留出位移余量）⇒ 背景也要往下补 20px，否则旗面整体上移 20px
          + "background-image:url('" + uri + "');background-position:-" + (i * STEP) + 'px 20px;'
          + '--amp:' + amp + ';animation-delay:-' + (i * 0.03).toFixed(2) + 's"></div>');
      }
      box.innerHTML = parts.join('');
      box.setAttribute('data-built', '1');
    } catch (e) { wbWarn(e) }
  }
  function ensureBootArt(id) {
    try {
      var ov = document.getElementById('boot-overlay');
      if (!ov) return;
      var old = document.getElementById('boot-art');
      if (id !== 'ideal2') { if (old && old.parentNode) old.parentNode.removeChild(old); return; }
      if (old && old.getAttribute('data-ver') === ART_VER) return;   // 同版本：保留（重建会重启动画）
      if (old && old.parentNode) old.parentNode.removeChild(old);     // 旧版本：拆掉重建
      var d = document.createElement('div');
      d.id = 'boot-art';
      d.className = 'ba-stage';
      d.setAttribute('data-ver', ART_VER);
      d.innerHTML = BA_HTML;
      ov.appendChild(d);
      buildFlagStrips(d);
    } catch (e) { wbWarn(e) }
  }
  // 2026-10-22（宿主：切到别的场景后，启动动画预览就看不见了）——
  //   #boot-overlay 原本挂在 #harness-view 里面，一切场景那个 .view 就 display:none，遮罩跟着消失。
  //   这里把它**提到 body 上**（只提一次）并加 .lifted（position:fixed 盖满整窗）⇒ 任何页签下预览/启动进度都看得见。
  function liftOverlay() {
    var el = document.getElementById('boot-overlay');
    if (!el) return null;
    if (el.parentNode !== document.body) document.body.appendChild(el);
    el.classList.add('lifted');
    return el;
  }
  function apply(id) {
    try {
      var ov = liftOverlay();
      if (!ov) return false;
      ov.setAttribute('data-anim', String(id || 'classic'));
      ensureBootVideo(String(id || "classic"));
      ensureBootArt(String(id || 'classic'));
      return true;
    } catch (e) { return false; }
  }
  try {
    var F = window.app && window.app.file;
    if (F && F.read) {
      if (!window.__bpwTicks) window.__bpwTicks = 0; if (++window.__bpwTicks % 5 === 0) console.log('tick ' + window.__bpwTicks + ' hidden=' + document.hidden);
      Promise.resolve(F.read(CFG)).then(function (r) {
        var txt = (typeof r === 'string') ? r : ((r && (r.text || r.content)) || '');
        var id = 'classic';
        try { var j = JSON.parse(txt); if (j && j.id) id = String(j.id); } catch (e) { wbWarn(e) }
        apply(id);
      }).catch(function () { apply('classic'); });
    }
  } catch (e) { wbWarn(e) }
  window.__bootPreview = function (id) {
    try {
      var ov = document.getElementById('boot-overlay');
      if (!ov) return false;
      var play = function (real) {
        var rid = String(real || 'classic');
        ov = liftOverlay() || ov;          // 预览也走"提 body"（切到别的场景同样看得见）
        ov.classList.remove('hide', 'err');
        ov.setAttribute('data-anim', rid);
        ensureBootVideo(rid);
        ensureBootArt(rid);
        window.__bootId = rid;
        if (window.__bootPaint) {
          window.__bootPaint({ stage: 'anim', pct: 42, text: '启动动画预览：' + rid, detail: '1.8 秒后自动收起' });
        }
        setTimeout(function () {
          try { if (window.__bootFinish) window.__bootFinish(); else ov.classList.add('hide'); } catch (e) { wbWarn(e) }
        // 2026-10-21：视频 7.5s；三幕动画 ideal2 要 11s 才能看完三幕
        }, (rid === 'video') ? 7500 : ((rid === 'ideal2') ? 11000 : 1800));
      };
      if (id) { play(id); return true; }
      // 2026-10-19 23:5x（宿主：设置里改了但预览没变）—— 不传 id 时**现读一遍配置**：
      //   插件里刚点完卡片，菜单里的预览立刻就是新的（不用等下次启动）。
      var F = window.app && window.app.file;
      if (F && F.read) {
        Promise.resolve(F.read(CFG)).then(function (r) {
          var txt = (typeof r === 'string') ? r : ((r && (r.text || r.content)) || '');
          var cur = 'classic';
          try { var j2 = JSON.parse(txt); if (j2 && j2.id) cur = String(j2.id); } catch (e) { wbWarn(e) }
          play(cur);
        }).catch(function () { play(ov.getAttribute('data-anim') || 'classic'); });
      } else {
        play(ov.getAttribute('data-anim') || 'classic');
      }
      return true;
    } catch (e) { return false; }
  };
})();

// ==========================================================================================
// 2026-10-20（宿主：把常用网站的"智能抠图"做成**本地**工具）—— 场景「抠图」的主面板
//   引擎：本地 venv 里的 rembg（主进程 app.cut.run 起一次进程，算完就退，不常驻；图片不出本机）。
//   图片来源：① 左边「文件管理」里单击图片 ⇒ 走 window.__kunViews[面板id].show({path}) 送进来
//            ② 面板上的「选择图片…」(app.pickFile 系统对话框) ③ 直接把图片拖进来 (app.filePath)
//   输出：同目录 `<原名>_抠图.png`（带透明通道），旁边给 复制路径 / 定位 / 系统打开。
// ==========================================================================================
// 2026-10-20（宿主：「不要做成场景，做成一个小工具放在 CPU 左边，剪刀图标和其它图标风格一致」
//            + 「只有开始抠图吗，有没有橡皮或者扩选」）—— 顶栏「本地抠图」小工具
//   · 按钮：.titlebar-controls 里、负载胶囊（#tbs-load）**左边**；16px 线稿剪刀，与手机/月亮同一套 .tb-btn
//   · 弹层：居中（最宽 980、最高 88vh），左原图右结果 = 一块可精修的画布
//   · 引擎：<盘根>:\DSH\工具\抠图（rembg，离线）→ app.cut.run；读/存 PNG → app.cut.read / app.cut.write
//   · 精修（答宿主的问题：自动抠图只是第一步）：
//       橡皮擦 = 把不要的地方擦成透明；恢复笔 = 把擦掉/误抠的地方补回来（按自动结果的 alpha）
//       扩选 +N / 缩减 -N = 边缘整体外扩 / 内收 N 像素；羽化 N = 边缘过渡变软
//       撤销 / 重置（回到自动结果）/ 保存（覆盖 <原名>_抠图.png）/ 复制路径 / 定位
//   ⚠ 只有点过「✂ 自动抠图」之后才有画布可修；编辑全在本地 canvas，不联网。
// ==========================================================================================
/* 开源版：本地抠图入口已移除 */
// ==========================================================================================
// 2026-10-20（dg-dsh 派单）—— 顶栏「本地模型」开关（**只在主窗口**）
//   状态：app.localmodel.status() → {running,pid,vramFreeMb,modelReady}（亮=开 / 灰=关）
//   点击：app.localmodel.toggle()（脚本最多 90s：启动要等 /health + 真出字；启动中显示 loading）
//   悬停：本地 Qwen3-8B（GPU）· 显存空闲 N MB · 不用时关掉释放
//   失败：把脚本 stderr 最后一行弹出来（常见：显存不足 <5000MB）
//   ⛔ 不动引擎、不动 profile：只调 <盘根>:\DSH\工具\本地模型.mjs
// ==========================================================================================
(function localModelTopbar() {
  var LM = window.app && window.app.localmodel;
  // 只在主窗口（分离窗口是一窗一场景，别让这个开关重复出现）
  try { if (/[?&]solo=1/.test(location.search || '')) return; } catch (e) { return; }

  // ⟳ 重注入：把上一份按钮**全清掉**（可能不止一个：旧闭包的 place() 定时器会把摘下来的按钮再插回去）
  try {
    var olds = document.querySelectorAll('#btn-localmodel');
    for (var oi = 0; oi < olds.length; oi++) { if (olds[oi].parentNode) olds[oi].parentNode.removeChild(olds[oi]); }
  } catch (e) { wbWarn(e) }
  window.__lmGen = (window.__lmGen || 0) + 1;
  var MY_GEN = window.__lmGen;

  var ICON = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">'
    + '<rect x="2.7" y="2.7" width="10.6" height="10.6" rx="2.2" stroke="currentColor" stroke-width="1.25"/>'
    + '<rect x="5.5" y="5.5" width="5" height="5" rx="1.1" stroke="currentColor" stroke-width="1.25"/>'
    + '<path d="M6.4 2.7V1.3M9.6 2.7V1.3M6.4 14.7v-1.4M9.6 14.7v-1.4M2.7 6.4H1.3M2.7 9.6H1.3M14.7 6.4h-1.4M14.7 9.6h-1.4" stroke="currentColor" stroke-width="1.05" stroke-linecap="round"/>'
    + '</svg>';

  var st = { running: false, vram: null, modelReady: null, busy: false, err: '', at: 0 };
  var btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'tb-btn tb-tools lm-pill lm-off';
  btn.id = 'btn-localmodel';
  btn.innerHTML = ICON + '<span class="lm-txt">本地模型 关</span>';

  function toast(msg, bad) {
    try {
      // 2026-11-12（皮肤）：优先走顶栏通知组件 —— 全站只留一份 toast 实现，
      //   底部寿命条 / 悬停停表 / 错误 ≥8 秒才对得上；下面这段只在老壳里兜底。
      if (typeof window.__tbsToast === 'function') { window.__tbsToast(msg, bad); return; }
      var box = document.querySelector('.tbs-toasts');
      if (!box) { box = document.createElement('div'); box.className = 'tbs-toasts'; document.body.appendChild(box); }
      var t = document.createElement('div');
      t.className = 'tbs-toast' + (bad ? ' bad' : '');
      t.textContent = msg;
      t.style.setProperty('--tbs-stay', '4600ms');   // 底部寿命条按这个时长走，与下面的 4600 同步
      box.appendChild(t);
      setTimeout(function () { t.classList.add('out'); setTimeout(function () { t.remove(); }, 320); }, 4600);
    } catch (e) { wbWarn(e) }
  }

  function place() {
    if (window.__lmGen !== MY_GEN) return;     // 旧闭包（⟳ 之前那份）不再往 DOM 里插东西
    var controls = document.querySelector('#titlebar .titlebar-controls');
    if (!controls) return;
    if (btn.parentNode !== controls) {
      // 2026-10-20（宿主报"最小化没反应"后）—— 挪到 **⟳ 左边**：离窗口控制区（─ □ ✕）远一点，
      //   以后 pill 再变宽也碰不到最小化/最大化/关闭那三颗。
      var ref = document.getElementById('btn-refresh') || document.getElementById('btn-plugins')
        || document.getElementById('btn-theme') || null;
      if (ref && ref.parentNode === controls) controls.insertBefore(btn, ref);
      else controls.appendChild(btn);
    }
  }

  function paint() {
    var on = !!st.running;
    btn.classList.toggle('lm-on', on && !st.busy);
    btn.classList.toggle('lm-off', !on && !st.busy);
    btn.classList.toggle('lm-busy', !!st.busy);
    btn.disabled = false;
    // 带字：开=绿「本地模型 开」/ 关=灰「本地模型 关」/ 忙=琥珀「启动中…」「停止中…」
    var txt = btn.querySelector('.lm-txt');
    if (txt) {
      txt.textContent = st.busy
        ? ('本地模型 ' + (on ? '停止中…' : '启动中…'))
        : ('本地模型 ' + (on ? '开' : '关'));
    }
    var vr = (typeof st.vram === 'number') ? ('显存空闲 ' + st.vram + ' MB') : '显存空闲 —';
    var tip = '本地 Qwen3-8B（GPU）· ' + vr + ' · 不用时关掉释放';
    tip += on ? '\n（运行中 —— 点一下停掉，释放显存）' : '\n（点一下启动，约 10 秒）';
    if (st.busy) tip = '正在启动/停止本地模型…（最多 90 秒）';
    if (st.modelReady === false) tip += '\n⚠ 模型文件没找到（<模型目录>\\qwen3-8b）';
    if (st.err) tip += '\n⚠ ' + st.err;
    btn.title = tip;
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  }

  function refresh() {
    if (!LM || !LM.status) { st.err = '这个 GUI 版本还没有本地模型通道（要重启一次工作台）'; paint(); return; }
    Promise.resolve(LM.status()).then(function (r) {
      if (!r) { st.err = '读不到状态'; paint(); return; }
      if (typeof r.vramFreeMb === 'number') st.vram = r.vramFreeMb;
      if (r.modelReady === false) st.modelReady = false; else st.modelReady = true;
      if (r.ok) { st.err = ''; st.running = !!r.running; st.at = Date.now(); }
      else st.err = r.err || '读不到状态';
      paint();
    }).catch(function (e) { st.err = (e && e.message) || String(e); paint(); });
  }

  function toggle() {
    if (st.busy) return;
    if (!LM || !LM.toggle) { st.err = '要重启一次工作台才有开关通道'; paint(); return; }
    st.busy = true; st.err = ''; paint();
    var t0 = Date.now();
    Promise.resolve(LM.toggle()).then(function (r) {
      st.busy = false;
      if (r && typeof r.vramFreeMb === 'number') st.vram = r.vramFreeMb;
      if (r && r.ok) {
        st.running = !!r.running;
        toast('本地模型：' + (st.running ? '已启动' : '已停止') + ' · ' + Math.round((Date.now() - t0) / 1000) + ' 秒', false);
      } else {
        if (r && typeof r.running === 'boolean') st.running = r.running;
        st.err = (r && r.err) || '切换失败';
        toast('本地模型切换失败：' + st.err, true);
      }
      paint();
    }).catch(function (e) {
      st.busy = false;
      st.err = (e && e.message) || String(e);
      toast('本地模型切换失败：' + st.err, true);
      paint();
    });
  }

  btn.addEventListener('click', function (ev) { ev.stopPropagation(); toggle(); });
  place();
  var tries = 0;
  var tm = setInterval(function () {
    place();
    if (++tries > 25) clearInterval(tm);
  }, 400);
  refresh();
  // 只在窗口有焦点时每 20 秒对一次状态（不额外养进程：脚本本身 0.2s 就跑完）
  setInterval(function () {
    if (document.hidden || !document.hasFocus()) return;
    if (st.busy) return;
    refresh();
  }, 20000);
  window.addEventListener('focus', function () { if (!st.busy) refresh(); });
  paint();
})();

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
    startBiliTrack(wv, meta);   // 2026-10-19：B站场景「当前视频」同步（非 B站场景内部直接 return）
    startBiliProbe(wv, meta);   // 2026-10-19 临时：点击探针（定位完删掉）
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
