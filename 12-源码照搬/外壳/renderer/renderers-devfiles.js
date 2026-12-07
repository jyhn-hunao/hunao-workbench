// 渲染分区 · devfiles（2026-12-07 · 超线拆分）
//
// 本组面板：file
// 从 renderers-devfiles.js 按面板边界整段切出：只为把单文件压到 1500 行红线以内，块内实现一行未改。
//
// ⚠ 本文件**不声明** var renderers = {}（那是 renderers.js 的活），只往上面挂 type；
// ⚠ 顶层声明一律 function，不用 const/let —— ⟳ 会带时间戳重复加载本文件，重复声明会直接报错；
// ⚠ 加载顺序：renderers.js 在前（建对象 + 共享 helper），本文件在后（挂 type）。
//
// 2026-12-07：自我复盘（review-files / review-doc + sr* 工具）拆到 renderers-review.js；
//   MCP / webai 桥 / 焦点自愈 / 置顶等壳级 IIFE 拆到 renderers-review-tools.js（原文件尾段）。
//
/* global el, flowFindView, makePanel, renderers, wbWarn, wireHeadNoDrag */
renderers['file'] = (body, meta, head) => {
  var K = (window.app && window.app.oa) || {};   /* ★ 只用 oa 命名空间（场景隔离要求） */
  var ONLY = (meta && meta.mode) || '';
  var disposed = false;
  // ★ 根目录可由场景 json 指定：面板写 "root": "<盘根>:\\" 就是 E 盘根（「视频工作流」场景的素材管理）；
  //   不写 = <客户> OA 工程目录（老场景原样不变）。真正的 LOCAL_ROOT 在下面 normWin 之后算（要用到它）。
  // ★ 归一化 + 当前目录显示（绿色路径标签跟着窗口走；路径太长就压中间、保留首尾）
  var normWin = function (p) { return String(p || '').replace(/[\\/]+/g, '\\').replace(/\\+$/, ''); };
  var shortPath = function (full, root, maxTail) {
    var f = normWin(full), r = normWin(root);
    var tail = f;
    if (r.length && f.toLowerCase().indexOf(r.toLowerCase()) === 0) {
      tail = f.slice(r.length).replace(/^\\+/, '');
    }
    if (!tail) return '';   /* 空 = 就是项目根（或根之外，由调用方另行处理） */
    var mt = maxTail || 28;
    if (tail.length <= mt) return tail;
    /* ★ 压中间：按"从尾部往前数"切，避免把中文/宽字符切出半截造成乱码感 */
    return '…\\' + tail.slice(tail.length - (mt - 1));
  };
  var IMG_RE = /\.(png|jpe?g|gif|webp|bmp)$/i;
  var VID_RE = /\.(mp4|mov|mkv|webm|m4v|avi|flv|wmv|mpe?g|ts)$/i;
  // ★ 根目录（面板级配置）：默认<客户> OA 工程目录，场景 json 里 "root" 可换根
  var DISP_ROOT = String((meta && meta.root) || '<资料库>');
  var LOCAL_ROOT = normWin(DISP_ROOT) || DISP_ROOT;
  // ★ 2026-10-20（宿主：「文件管理默认 C/D/E/F 盘」）—— 场景 json 写 "drives": ["C","D","E","F"]（或 true）
  //   ⇒ 面板一开始停在「此电脑」：列这几个盘（带可用/总量，读 app.sys.disks 零子进程），双击进盘；
  //     进盘后「↑ 上级」先回盘根、再回「此电脑」。
  //   ⛔ 不写 drives 的场景（<客户> OA / 视频工作流 / 设计杂活）行为一个字不变。
  var DRIVES = (function () {
    var d = meta && meta.drives;
    if (!d) return null;
    var arr = (d === true) ? ['C', 'D', 'E', 'F'] : (Array.isArray(d) ? d : null);
    if (!arr) return null;
    var out = arr.map(function (x) {
      var m = /^([A-Za-z])/.exec(String(x || '').trim());
      return m ? m[1].toUpperCase() : '';
    }).filter(function (x) { return !!x; });
    return out.length ? out : null;
  })();
  // 从任意路径取"它所在的盘根"（<盘根>:\）；取不到返回 ''
  var driveRootOf = function (p) {
    var m = /^([A-Za-z]):[\\/]/.exec(String(p || ''));
    return m ? m[1].toUpperCase() + ':\\' : '';
  };
  var isImg = function (n) { return IMG_RE.test(String(n || '')); };
  var isVid = function (n) { return VID_RE.test(String(n || '')); };
  // ★ 本地媒体直接交给浏览器解码（file:// 子资源实测可用）：不经过 IPC 传 base64，
  //   大图 / 视频也能秒开（原来的 IPC 读图有 12MB 上限，E 盘素材动辄几十 MB）。
  //   路径按段 encodeURIComponent，中文、空格、# 都不会出问题。
  // ⚠ 别再用 encodeURIComponent 逐段编码（老 bug，2026-09-26 修）：那会把盘符的冒号也编成 %3A
  //   ⇒ file:///E%3A/… 这种地址浏览器认不出盘符，本地缩略图/大图一律"破图"。
  //   encodeURI 会保留 : 和 /，只编码中文/空格等；文件名里可能出现的 # ? 单独转义（跟 flow 渲染器那份写法一致）。
  var fileUrl = function (p) {
    var s = String(p || '').replace(/\\/g, '/').replace(/^\/+/, '');
    return 'file:///' + encodeURI(s).replace(/#/g, '%23').replace(/\?/g, '%3F');
  };
  // 显示 / 复制用的好看路径：盘根补一个反斜杠（E: → <盘根>:\）
  var nicePath = function (p) { var s = normWin(p); return /^[A-Za-z]:$/.test(s) ? s + '\\' : s; };
  // 只取文件名（含扩展名）：右键「复制文件名称」用；路径末尾的斜杠先摘掉
  var baseNameOf = function (p) {
    var s = String(p || '').replace(/[\\/]+$/, '');
    var i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
    return i >= 0 ? s.slice(i + 1) : s;
  };
  // ★ 单击文件 ⇒ 送到本场景的「预览」面板（2026-09-26 加，「设计杂活」场景要求"单击就能预览"）。
  //   预览面板（renderers.view）把自己的 API 注册在 window.__kunViews[面板id]，
  //   面板都在同一个文档里 ⇒ 直接调函数即可，**不需要任何新 IPC**（跟流程画布双击节点同一条路）。
  //   场景 json 里给本面板写 "viewPanel": "<预览面板id>" 指定送给谁；没写 = 送第一个注册的预览面板；
  //   场景里根本没有预览面板 ⇒ 静默跳过，单击仍然只是"选中"（跟以前一样，不会报错）。
  var previewTo = function (full, title) {
    try {
      var VP = (typeof flowFindView === 'function') ? flowFindView(meta && meta.viewPanel) : null;
      if (VP && typeof VP.show === 'function') { VP.show({ path: full, title: String(title || '') }); return true; }
    } catch (e) { wbWarn(e) }
    return false;
  };

  var mk = function (tag, cls, txt) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (txt != null) n.textContent = txt;
    return n;
  };
  // ★ 标题栏里的按钮：阻断 mousedown/mouseup（否则会被面板拖拽把手吃掉，点了没反应）
  //   ★2026-10-13★ 实现提到公共工具 APP_RENDER_UTILS.wireHeadNoDrag（一处实现，预览面板共用）
  var wireHeadBtn = function (node) {
    var U = window.APP_RENDER_UTILS;
    return (U && U.wireHeadNoDrag) ? U.wireHeadNoDrag(node) : node;
  };
  var fmtSize = function (n) {
    if (n == null || n === 0) return '';
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
    return (n / 1073741824).toFixed(2) + ' GB';
  };
  var fmtTime = function (t) {
    if (!t) return '';
    var d = new Date(t * 1000), p = function (x) { return String(x).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  };
  var showTip = function (txt, ms) {
    if (!tip) return;
    tip.textContent = txt || '';
    tip.style.display = txt ? '' : 'none';
    if (ms && txt) setTimeout(function () { if (!disposed && tip.textContent === txt) { tip.textContent = ''; tip.style.display = 'none'; } }, ms);
  };

  // 右键菜单全场只留一个：两个栏（本地 / 云端）各画各的，但换栏 / 换场景先收掉上一个。
  //   具体的菜单内容在 makePane 里（要读那一栏的 state / load，不能放外面）。
  var ctxLive = null;
  var closeAnyCtx = function () {
    if (!ctxLive) return;
    var c = ctxLive;
    ctxLive = null;
    try { c.close(); } catch (e) { wbWarn(e) }
  };

  body.classList.add('oa-file');
  var tip = mk('div', 'oa-file-tip', '');
  tip.style.display = 'none';
  var wrap = mk('div', 'oa-file-wrap');
  body.appendChild(tip);
  body.appendChild(wrap);

  // 图片大图浮层（fallbackFull：file:// 加载失败时退回 IPC 读图，双保险）
  function bigImage(src, title, fallbackFull) {
    var ov = mk('div', 'oa-img-overlay');
    var bar = mk('div', 'oa-img-bar');
    var close = mk('span', 'oa-img-x', '关闭 ✕');
    close.addEventListener('click', function () { ov.remove(); });
    bar.appendChild(mk('span', null, title));
    bar.appendChild(close);
    var im = document.createElement('img');
    im.src = src; im.className = 'oa-img-big';
    if (fallbackFull) {
      var tried = false;
      im.addEventListener('error', function () {
        if (tried || disposed || !K.image) return;
        tried = true;
        Promise.resolve(K.image(fallbackFull)).then(function (res) {
          if (disposed) return;
          if (res && res.ok) im.src = res.dataUrl;
          else showTip('图片读取失败：' + ((res && res.err) || ''), 5000);
        }).catch(function () {});
      });
    }
    im.addEventListener('click', function (ev) { if (ev.target === im) ov.remove(); });
    ov.appendChild(bar); ov.appendChild(im);
    body.appendChild(ov);
  }

  // 视频播放浮层：面板里直接播（素材挑片不用来回切播放器），也能一键丢给系统播放器
  function bigVideo(src, title, fullPath) {
    var ov = mk('div', 'oa-img-overlay');
    var bar = mk('div', 'oa-img-bar');
    var play = mk('span', 'oa-img-btn', '用系统播放器打开');
    play.title = nicePath(fullPath);
    play.addEventListener('click', function (e) {
      e.stopPropagation();
      try { if (K.openPath) K.openPath(nicePath(fullPath)); } catch (err) { wbWarn(err) }
    });
    var close = mk('span', 'oa-img-x', '关闭 ✕');
    close.addEventListener('click', function () {
      var v = ov.querySelector('video');
      try { if (v) v.pause(); } catch (e2) { wbWarn(e2) }
      ov.remove();
    });
    bar.appendChild(mk('span', null, title));
    bar.appendChild(play);
    bar.appendChild(close);
    var vd = document.createElement('video');
    vd.src = src; vd.className = 'oa-img-big';
    vd.controls = true; vd.autoplay = true; vd.playsInline = true;
    ov.appendChild(bar); ov.appendChild(vd);
    body.appendChild(ov);
  }

  // 单个面板（本地或云端），互相独立
  function makePane(side) {
    var isLocal = (side === 'local');
    var pane = mk('div', 'oa-file-pane oa-file-' + side);
    var bar = mk('div', 'oa-file-pane-hd');
    bar.style.display = 'none';   // 工具条已移到面板标题栏，内容区只留列表
    var list = mk('div', 'file-list oa-file-list');
    pane.appendChild(bar); pane.appendChild(list);
    wrap.appendChild(pane);
    // showIgnored：是否显示被 .gitignore 忽略的条目（默认藏；面板标题行的「已忽略 N」开关翻它）
    // want：外部（Git 面板）要求「定位到某个文件」时记完整路径；父目录加载完后由 applyLocated 选中并滚到可见
    var state = { root: '', atDrives: false, showIgnored: false, want: '' };
    var wantTimer = 0;

    // ★2026-12-01★ 行右键菜单：打开 / 在资源管理器显示 / 复制路径 / 删除（进回收站）
    // 为什么自己画浮层：行是 div，系统菜单只认原生元素；自己画才能跟主题一致，也能给危险项单独分隔。
    // ⛔ 只在本地栏挂（云端没有回收站）；删除一律走 app.trashPath，失败就报错，绝不退化成永久删除。
    var ctxEl = null;
    var ctxClose = function () {
      if (ctxEl && ctxEl.parentNode) ctxEl.parentNode.removeChild(ctxEl);
      ctxEl = null;
      document.removeEventListener('mousedown', ctxOut, true);
      document.removeEventListener('keydown', ctxEsc, true);
      if (ctxLive && ctxLive.close === ctxClose) ctxLive = null;
    };
    var ctxOut = function (ev) { if (ctxEl && !ctxEl.contains(ev.target)) ctxClose(); };
    var ctxEsc = function (ev) { if (ev.key === 'Escape') { ev.stopPropagation(); ctxClose(); } };
    var ctxRow = function (label, fn) {
      var it = mk('div', 'oa-file-menu-item', label);
      it.addEventListener('click', function () { ctxClose(); fn(); });
      return it;
    };
    // 删除：两步确认 → 主进程进回收站（可恢复）→ 刷新这一栏
    var askDelete = function (full, isDir, name, rowEl) {
      var what = isDir ? '文件夹' : '文件';
      var ask = (typeof window.__wbConfirm === 'function')
        ? window.__wbConfirm({
          kind: 'warn', icon: 'trash', title: '删除' + what,
          message: name + '\n' + full + '\n\n会移到系统回收站，可以从回收站恢复；不会直接永久删除。',
          points: isDir ? ['连同这个文件夹里的所有内容一起移到回收站'] : [],
          okText: '移到回收站', cancelText: '取消'
        })
        : Promise.resolve(window.confirm('删除' + what + '？\n' + full + '\n\n会移到系统回收站（可恢复）。'));
      Promise.resolve(ask).then(function (yes) {
        if (!yes || disposed) return;
        var A = (window.app && window.app.app) || {};
        if (!A.trashPath) { showTip('这次启动的界面还没有删除能力 ⇒ 重启一次工作台', 5000); return; }
        Promise.resolve(A.trashPath(full)).then(function (r) {
          if (disposed) return;
          if (!r || r.ok === false) { showTip('删除失败：' + ((r && r.err) || '未知原因'), 6000); return; }
          showTip('已移到回收站：' + name, 3200);
          // 树形列表：只把这一节点从树上摘掉，别整棵重读（重读会把用户展开的目录全收起来）
          var item = (treeMode && rowEl && rowEl.closest) ? rowEl.closest('.oa-tree-item') : null;
          if (item && item.parentNode) { item.parentNode.removeChild(item); return; }
          // 删的正是当前所在目录（或它的下级）⇒ 退到还活着的那一层；其余情况原地刷新
          var gone = normWin(full), cur = normWin(state.root);
          if (cur.toLowerCase().indexOf(gone.toLowerCase()) === 0) load(gone.replace(/\\[^\\]+$/, '') || nicePath(LOCAL_ROOT));
          else load(state.root || nicePath(LOCAL_ROOT));
        }).catch(function (e) { wbWarn(e); showTip('删除失败：' + ((e && e.message) || e), 6000); });
      });
    };
    var openCtxMenu = function (ev, full, isDir, name, rowEl) {
      ev.preventDefault(); ev.stopPropagation();
      closeAnyCtx();
      var box = mk('div', 'oa-file-menu');
      box.appendChild(ctxRow(isDir ? '打开这一层' : '预览', function () {
        if (isDir) { load(full); return; }
        if (!previewTo(full, name)) showTip('这个场景没有预览面板；双击看大图 / 视频', 3200);
      }));
      box.appendChild(ctxRow('在资源管理器里显示', function () {
        var A = (window.app && window.app.app) || {};
        if (!A.revealPath) { showTip('这次启动的界面还没有定位能力 ⇒ 重启一次工作台', 5000); return; }
        Promise.resolve(A.revealPath(full)).then(function (r) {
          if (r && r.ok === false) showTip('定位失败：' + (r.err || ''), 5000);
        }).catch(function (e) { wbWarn(e); });
      }));
      box.appendChild(ctxRow('复制路径', function () {
        var done = false;
        try { navigator.clipboard.writeText(nicePath(full)); done = true; } catch (e) { wbWarn(e) }
        if (!done) { showTip('复制失败：剪贴板不可用', 4000); return; }
        showTip('✓ 已复制：' + nicePath(full), 2200);
      }));
      // 2026-12-07（用户）：只要文件名（含扩展名）时不用先复制整条路径再自己删
      box.appendChild(ctxRow('复制文件名称', function () {
        var txt = baseNameOf(full);
        if (!txt) { showTip('复制失败：文件名为空', 4000); return; }
        var done = false;
        try {
          var wr = navigator.clipboard.writeText(txt);
          if (wr && typeof wr.catch === 'function') {
            wr.catch(function (e) { wbWarn(e); showTip('复制失败：剪贴板不可用', 4000); });
          }
          done = true;
        } catch (e) { wbWarn(e) }
        if (!done) { showTip('复制失败：剪贴板不可用', 4000); return; }
        showTip('✓ 已复制名称：' + txt, 2200);
      }));
      box.appendChild(mk('div', 'oa-file-menu-sep'));
      box.appendChild(ctxRow('删除' + (isDir ? '文件夹' : '文件') + '…', function () { askDelete(full, isDir, name, rowEl); }));
      document.body.appendChild(box);
      // 贴着鼠标弹；右下贴边时翻到鼠标左侧 / 上方（菜单不滚动，宁可翻过去）
      var w = box.offsetWidth, h = box.offsetHeight;
      var winW = window.innerWidth || 1200, winH = window.innerHeight || 800;
      // 2026-12-02：场景栏在窗口底部 —— 可用底边要减掉栏高，否则菜单最后几项正好落进栏里
      var bottom = winH - (typeof wbScenebarH === 'function' ? wbScenebarH() : 0) - 8;
      if (h > bottom - 8) {          // 菜单比可用高度还高 ⇒ 收紧，内部滚动（不压栏）
        box.style.maxHeight = Math.max(120, bottom - 8) + 'px';
        h = box.offsetHeight;
      }
      var x = ev.clientX, y = ev.clientY;
      if (x + w + 8 > winW) x = Math.max(8, x - w);
      if (y + h > bottom) y = Math.max(8, bottom - h);
      box.style.left = Math.round(x) + 'px';
      box.style.top = Math.round(y) + 'px';
      ctxEl = box;
      ctxLive = { close: ctxClose };
      // 下一拍再挂监听：否则这一次 contextmenu 自己就把菜单关掉了
      setTimeout(function () {
        if (!ctxEl) return;
        document.addEventListener('mousedown', ctxOut, true);
        document.addEventListener('keydown', ctxEsc, true);
      }, 0);
    };
    // ★2026-11-24★ 树形文件列表（场景 json 写 "tree": true）：目录不再"进一层换一整屏"，
    //   而是作为可展开节点留在原树里；点击文件夹 = 展开/收起，点文件 = 预览。
    var treeMode = isLocal && !!(meta && meta.tree);
    var JUNK_META = /^(\._|\.DS_Store$|Thumbs\.db$|desktop\.ini$)/i;
    var treeSort = function (arr) {
      return arr.slice().sort(function (a, b) {
        if (!!a.isDir !== !!b.isDir) return a.isDir ? -1 : 1;
        return String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hans-CN', { numeric: true, sensitivity: 'base' });
      });
    };

    // —— 工具条内容 ——
    if (isLocal) {
      var pathTag = mk('span', 'oa-file-rootpath', DISP_ROOT);
      // ★ 这个后添加的 span 承载"当前目录那段"；整条标签文字 = 根目录 + 它
      //   （进了子目录 → 它是 '\backend\src'；跳出根目录 → 它直接覆盖成完整路径）
      var pathTagExt = mk('span', 'oa-file-rootpath-ext', '');
      pathTag.appendChild(pathTagExt);
      pathTag.title = '点击复制当前文件夹路径：' + DISP_ROOT;
      // 当前文件夹的绝对路径（本地栏未就绪时就是根目录）
      var curDir = function () { return normWin(state.root) || LOCAL_ROOT; };
      pathTag.addEventListener('click', function (e) {
        e.stopPropagation();
        if (state.atDrives) { showTip('现在停在「此电脑」（C / D / E / F），双击进入一个盘再复制路径', 2600); return; }
        var full = nicePath(curDir());
        try { navigator.clipboard.writeText(full); } catch (err) { wbWarn(err) }
        showTip('✓ 已复制当前路径：' + full, 2200);
        pathTag.classList.add('copied-flash');
        setTimeout(function () { pathTag.classList.remove('copied-flash'); }, 420);
      });
      var sub = mk('span', 'oa-file-subpath', '');
      var barHost = head || bar;            // ★ 挂到面板标题栏
      barHost.appendChild(wireHeadBtn(pathTag));
      // 2026-10-20（宿主：这条路径已经有一份了，重复）—— 绿色路径标签里已经带当前子目录（pathTagExt），
      //   再挂一条 "\项目工程\产物、素材…" 就是同一份路径写两遍 ⇒ 不挂。sub 仍保留给内部判断用。
      // barHost.appendChild(sub);
      var openBtn = mk('span', 'oa-file-headbtn', '打开');
      openBtn.title = '用资源管理器打开当前文件夹';
      openBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        if (state.atDrives) { showTip('先双击进入一个盘（这里没有"整台电脑"的文件夹）', 2600); return; }
        try { if (K.openFolder) K.openFolder(nicePath(curDir())); } catch (err) { wbWarn(err) }
      });
      var upBtn = mk('span', 'oa-file-headbtn', '↑ 上级');
      upBtn.title = '回到上级目录（不会超过场景根目录）';
      upBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        if (state.atDrives) return;
        var cur = String(state.root || '').replace(/[\\/]+$/, '');
        var nr = function (x) { return String(x || '').replace(/[\\/]+/g, '\\').toLowerCase(); };
        // ★ drives 模式：盘根 ⇒ 回「此电脑」（不然会一路退到盘外，显示成怪路径）
        if (DRIVES && /^[A-Za-z]:$/.test(cur)) { showDrives(); return; }
        if (!cur || nr(cur) === nr(LOCAL_ROOT)) return;
        var i = Math.max(cur.lastIndexOf('\\'), cur.lastIndexOf('/'));
        if (i <= 0) return;
        var nx = cur.slice(0, i);
        if (nr(nx).indexOf(nr(LOCAL_ROOT)) !== 0) {
          if (DRIVES) { showDrives(); return; }        // drives 模式的根 = 盘根，不越界
          nx = DISP_ROOT;
        }
        if (/^[A-Za-z]:$/.test(nx)) nx += '\\';   // 盘根要写成 "<盘根>:\"（"E:" 是盘符当前目录的相对形式）
        load(nx);
      });
      barHost.appendChild(wireHeadBtn(openBtn));
      barHost.appendChild(wireHeadBtn(upBtn));
      // ★2026-11-13★ 降噪开关（用户要求「git 工具不要显示被忽略的目录和文件」）：
      //   默认把 .gitignore 命中的条目藏起来（node_modules/、引擎/、工作区/ 这类一列就满屏），
      //   真要看的时候点这一颗「已忽略 N」才显示 —— 计数由主进程返回（它才读得到 .gitignore 规则）。
      var ignBtn = mk('span', 'oa-file-headbtn ign-toggle', '已忽略');
      ignBtn.style.display = 'none';
      var ignTipl = function () {
        return state.showIgnored
          ? '正在显示被 .gitignore 忽略的条目（画淡的那几行）；点一下重新藏起来'
          : '被 .gitignore 忽略的目录/文件默认不显示；点一下显示它们';
      };
      ignBtn.title = ignTipl();
      ignBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        state.showIgnored = !state.showIgnored;
        dirCache = Object.create(null);
        ignBtn.classList.toggle('on', state.showIgnored);
        ignBtn.title = ignTipl();
        load(state.atDrives ? '' : state.root);
      });
      barHost.appendChild(wireHeadBtn(ignBtn));
      // ★2026-11-24★ 全局搜索常驻入口：文件面板内容区第一行，点它打开搜索弹窗。
      //   为什么不塞进标题栏：左列只有 3/12 宽，标题栏已经放了路径 / 打开 / 上级 / 已忽略，
      //   再挤一颗按钮会换行；搜索是高频入口，放在列表上方反而更好找。快捷键 Ctrl+Shift+F。
      if (meta && meta.searchPanel) {
        var searchEntry = mk('div', 'oa-file-searchentry');
        searchEntry.setAttribute('role', 'button');
        searchEntry.tabIndex = 0;
        searchEntry.title = '搜索当前项目文件内容（' + (meta.searchShortcut || 'Ctrl+Shift+F') + '）\n双击结果跳到预览对应行';
        searchEntry.appendChild(mk('span', 'oa-file-searchentry-ic', '🔍'));
        searchEntry.appendChild(mk('span', 'oa-file-searchentry-t', '全局搜索'));
        searchEntry.appendChild(mk('span', 'oa-file-searchentry-k', meta.searchShortcut || 'Ctrl+Shift+F'));
        var openSearch = function (ev) {
          if (ev) { ev.preventDefault(); ev.stopPropagation(); }
          var reg = window.__kunDrawers && window.__kunDrawers[meta.searchPanel];
          if (reg && reg.toggle) { reg.toggle(); return; }
          showTip('搜索面板还没挂好：等场景加载完再点，或按 ' + (meta.searchShortcut || 'Ctrl+Shift+F'), 4200);
        };
        searchEntry.addEventListener('click', openSearch);
        searchEntry.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter' || ev.key === ' ') openSearch(ev);
        });
        pane.insertBefore(searchEntry, list);
      }
    } else {
      var TAGS = [['代码', '/opt/langchen_oa'], ['数据库', '/root/backup'],
                  ['备份', '/opt/langchen_oa_backups'], ['日志', '/var/log/nginx']];
      var barHost2 = head || bar;           // ★ 挂到面板标题栏
      TAGS.forEach(function (tg) {
        var b = mk('span', 'oa-file-root', tg[0]);
        b.title = '跳转：' + tg[1];
        b.addEventListener('click', function (e) { e.stopPropagation(); load(tg[1]); });
        barHost2.appendChild(wireHeadBtn(b));
      });
      var cpath = mk('span', 'oa-file-headpath', '');
      barHost2.appendChild(cpath);
      state.cpath = cpath;
    }

    // —— 树形列表：根目录只加载一层，子目录按需展开；展开过的节点留在原树里，不再"下钻换屏" ——
    //   目录缓存：展开 / 定位 / 单链探测共用一次 readdir，避免同一目录来回读。
    var dirCache = Object.create(null);
    function joinTreePath(dir, name) {
      return normWin(dir).replace(/[\\/]+$/, '') + '\\' + String(name || '');
    }
    function readTreeDir(dir) {
      var key = normWin(dir).toLowerCase() + '|' + (state.showIgnored ? '1' : '0');
      if (dirCache[key]) return dirCache[key];
      var p = Promise.resolve(K.filesLocal ? K.filesLocal(dir, { showIgnored: !!state.showIgnored }) : null);
      dirCache[key] = p;
      p.catch(function () { delete dirCache[key]; });
      return p;
    }
    // 单链压缩：目录里只有一个目录、且没有文件时，把子目录名并入同一行，
    //   直到遇到分叉（有文件 / 多个目录）、源码根边界或 12 层保护上限。
    //   源码根（src/main/java 里的 java 等）保留为一行，包链 com/xh/mlw 再单独合并成一行。
    var TREE_SOURCE_ROOT = /^(java|kotlin|scala|groovy|resources|python|go|rust)$/i;
    function compactDirNode(entry, parentDir) {
      var full = joinTreePath(parentDir, entry.name);
      var label = String(entry.name || '');
      var node = entry;
      var guard = 0;
      function done() { return { entry: node, full: full, label: label }; }
      function step() {
        if (disposed || !K.filesLocal || guard++ >= 12 || TREE_SOURCE_ROOT.test(node.name)) return Promise.resolve(done());
        return readTreeDir(full).then(function (r) {
          if (disposed || !r || r.ok === false) return done();
          var rows = (r.rows || []).filter(function (x) { return !JUNK_META.test(x.name); });
          if (rows.length !== 1 || !rows[0].isDir) return done();
          node = rows[0];
          label += '/' + node.name;
          full = joinTreePath(full, node.name);
          return step();
        }).catch(function () { return done(); });
      }
      return step();
    }
    function appendTreeRows(rows, parentDir, depth, box, onOpen, compact) {
      var jobs = (rows || []).map(function (it, idx) {
        if (compact && it.isDir) {
          return compactDirNode(it, parentDir).then(function (c) {
            return { idx: idx, node: buildTreeItem(c.entry, parentDir, depth, onOpen, c) };
          });
        }
        return Promise.resolve({ idx: idx, node: buildTreeItem(it, parentDir, depth, onOpen, null) });
      });
      return Promise.all(jobs).then(function (list) {
        if (disposed) return;
        list.sort(function (a, b) { return a.idx - b.idx; });
        list.forEach(function (x) { box.appendChild(x.node); });
      });
    }
    function treeRowOf(full) {
      var want = String(full || '').toLowerCase();
      if (!want) return null;
      var nodes = list.querySelectorAll('.oa-file-tree-row[data-full]');
      for (var i = 0; i < nodes.length; i++) {
        if (String(nodes[i].getAttribute('data-full') || '').toLowerCase() === want) return nodes[i];
      }
      return null;
    }
    function treeSelectRow(row) {
      if (!row) return;
      Array.prototype.forEach.call(list.querySelectorAll('.oa-file-tree-row.sel, .oa-file-row.sel, .oa-thumb.sel'), function (x) { x.classList.remove('sel'); });
      row.classList.add('sel');
      try { row.scrollIntoView({ block: 'center' }); } catch (e) { wbWarn(e); }
    }
    function treeRowVisible(row) {
      var p = row && row.parentElement;
      while (p && p !== list) {
        if (p.classList && p.classList.contains('oa-tree-kids') && p.hidden) return false;
        p = p.parentElement;
      }
      return !!(row && row.isConnected);
    }
    function revealTreeWant() {
      var want = state.want;
      state.want = '';
      var f = normWin(want), root = normWin(state.root);
      if (!f) return;
      // 目标不在当前树根内：把它的父目录换成新的树根（仍然以树展示，不退回下钻列表）
      if (!root || f.toLowerCase().indexOf(root.toLowerCase() + '\\') !== 0) {
        var pi = f.lastIndexOf('\\');
        if (pi > 0) { state.want = f; load(f.slice(0, pi)); }
        return;
      }
      // 单链压缩后，目标路径里的中间目录不再都有独立行；按“最长的已压缩父目录前缀”逐层展开，
      //   而不是死按路径段数数（否则 src/main/java/com/xh/mlw 这种链会在 main 处找不到行）。
      var last = null, guard = 0;
      var step = function () {
        if (disposed || guard++ > 30) return;
        var target = treeRowOf(f);
        if (target && treeRowVisible(target)) { treeSelectRow(target); return; }
        var nodes = list.querySelectorAll('.oa-file-tree-row[data-full]');
        var pick = null, pickLen = -1;
        for (var i = 0; i < nodes.length; i++) {
          var row = nodes[i];
          if (!row.__treeOpen || !treeRowVisible(row)) continue;
          var rp = normWin(row.getAttribute('data-full') || '');
          if (!rp) continue;
          if (f.toLowerCase().indexOf(rp.toLowerCase() + '\\') !== 0) continue;
          if (rp.length > pickLen) { pick = row; pickLen = rp.length; }
        }
        if (!pick || pick === last) return;
        last = pick;
        Promise.resolve(pick.__treeOpen()).then(function () {
          if (disposed) return;
          step();
        }).catch(function () {});
      };
      step();
    }
    function applyLocated() {
      if (!state.want) return;
      if (treeMode && !state.atDrives) { revealTreeWant(); return; }
      var want = String(state.want).toLowerCase();
      state.want = '';
      var nodes = list.querySelectorAll('[data-full]');
      for (var i = 0; i < nodes.length; i++) {
        var full = String(nodes[i].getAttribute('data-full') || '').toLowerCase();
        if (full !== want) continue;
        Array.prototype.forEach.call(list.querySelectorAll('.oa-file-row.sel, .oa-thumb.sel'), function (x) { x.classList.remove('sel'); });
        nodes[i].classList.add('sel');
        try { nodes[i].scrollIntoView({ block: 'center' }); } catch (e) { wbWarn(e); }
        return;
      }
    }

    // 建一个树节点：row 自己 + 子节点容器；文件夹的单击 = 展开/收起，双击 = 确保展开
    //   opts = { full, label }：单链压缩时传叶子目录的真实路径 / 合并后的显示名。
    function buildTreeItem(it, dir, depth, onOpen, opts) {
      var item = mk('div', 'oa-tree-item');
      var full = (opts && opts.full) || joinTreePath(dir, it.name);
      var label = (opts && opts.label) || String(it.name || '');
      var row = mk('div', 'oa-file-tree-row' + (it.isDir ? ' is-dir' : '') + (it.ign ? ' oa-file-ignored' : ''));
      row.setAttribute('data-full', full);
      row.setAttribute('role', 'treeitem');
      row.setAttribute('aria-level', String(depth + 1));
      row.style.setProperty('--tree-depth', String(depth));
      row.style.paddingLeft = String(8 + depth * 14) + 'px';
      var arrow = mk('span', 'oa-tree-arrow', it.isDir ? '▸' : '');
      var ic = mk('span', 'oa-file-ic', it.isDir ? '📁' : '📄');
      row.appendChild(arrow); row.appendChild(ic);
      row.appendChild(mk('span', 'oa-file-name', label));
      row.appendChild(mk('span', 'oa-file-size', it.isDir ? '' : fmtSize(it.size)));
      row.appendChild(mk('span', 'oa-file-time', fmtTime(it.mtime)));
      row.title = it.isDir
        ? label + '\n单击展开 / 收起，双击确保展开（不会切走当前目录）'
        : label + (isLocal ? '\n单击在预览面板里看；双击看大图 / 视频' : '\n双击打开');
      // 右键 = 选中这一行 + 出菜单（选中态跟单击一致，用户看得出操作的是哪个）
      if (isLocal) {
        row.addEventListener('contextmenu', function (ev) {
          treeSelectRow(row);
          openCtxMenu(ev, full, !!it.isDir, label, row);
        });
      }
      item.appendChild(row);

      if (it.isDir) {
        var kids = mk('div', 'oa-tree-kids');
        kids.hidden = true;
        item.appendChild(kids);
        var opened = false, fetched = false, loading = false, loadPromise = null;
        var paintOpen = function (v) {
          opened = !!v;
          item.classList.toggle('open', opened);
          row.setAttribute('aria-expanded', opened ? 'true' : 'false');
          kids.hidden = !opened;
          ic.textContent = opened ? '📂' : '📁';
        };
        var ensure = function () {
          if (fetched) return Promise.resolve(true);
          if (loading) return loadPromise;
          loading = true;
          kids.innerHTML = '';
          kids.appendChild(mk('div', 'oa-tree-note', '读取中…'));
          loadPromise = readTreeDir(full).then(function (r) {
            if (disposed) return;
            if (!r || r.ok === false) {
              loading = false; fetched = true;
              kids.innerHTML = '';
              kids.appendChild(mk('div', 'oa-tree-note', '无法读取：' + ((r && r.err) || '')));
              return;
            }
            var rs = treeSort((r.rows || []).filter(function (x) { return !JUNK_META.test(x.name); }));
            kids.innerHTML = '';
            if (!rs.length) {
              loading = false; fetched = true;
              kids.appendChild(mk('div', 'oa-tree-note', '（空）'));
              return;
            }
            return appendTreeRows(rs, full, depth + 1, kids, onOpen, true).then(function () {
              loading = false; fetched = true;
            });
          }).catch(function (e) {
            loading = false; fetched = true;
            kids.innerHTML = '';
            kids.appendChild(mk('div', 'oa-tree-note', '读取异常：' + ((e && e.message) || '')));
          });
          return loadPromise;
        };
        row.__treeOpen = function () { paintOpen(true); return ensure(); };
        row.addEventListener('click', function () {
          treeSelectRow(row);
          if (opened) { paintOpen(false); return; }
          row.__treeOpen();
        });
        row.addEventListener('dblclick', function (ev) {
          ev.preventDefault();
          row.__treeOpen();
        });
      } else {
        if (isLocal) {
          row.draggable = true;
          row.addEventListener('dragstart', function (ev) {
            try { ev.preventDefault(); } catch (e) { wbWarn(e) }
            try { if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'copyMove'; } catch (e) { wbWarn(e) }
            try {
              if (K && typeof K.dragStart === 'function') K.dragStart(full);
              else showTip('拖拽需重启一次工作台后生效', 4000);
            } catch (err) { wbWarn(err) }
          });
          row.addEventListener('dragend', function () { setTimeout(function () { try { window.focus(); } catch (e) { wbWarn(e) } }, 30); });
        }
        row.addEventListener('click', function () {
          treeSelectRow(row);
          if (isLocal) previewTo(full, it.name);
        });
        row.addEventListener('dblclick', function () {
          if (IMG_RE.test(it.name) && K.image) { bigImage(fileUrl(full), it.name, full); return; }
          if (isLocal && previewTo(full, it.name)) return;
          if (onOpen) onOpen(it);
        });
      }
      return item;
    }
    function renderTree(list2, onOpen) {
      list.innerHTML = '';
      var box = mk('div', 'oa-file-tree');
      box.setAttribute('role', 'tree');
      list.appendChild(box);
      var rs = treeSort((list2 || []).filter(function (it) { return !JUNK_META.test(it.name); }));
      if (!rs.length) { box.appendChild(mk('div', 'oa-file-empty', '（空目录）')); return Promise.resolve(); }
      return appendTreeRows(rs, state.root, 0, box, onOpen, true);
    }

    function rows(list2, onOpen, onEnter) {
      list.innerHTML = '';
      if (treeMode && !state.atDrives) {
        renderTree(list2, onOpen).then(function () { if (!disposed) applyLocated(); }).catch(function (e) { wbWarn(e); });
        return;
      }
      if (!list2 || !list2.length) { list.appendChild(mk('div', 'oa-file-empty', '（空目录）')); applyLocated(); return; }

      // ★ 素材预览：图片 + 视频，一排两个（缩略图网格）
      //   本地：直接 file:// 出图 / 出首帧（大素材、几十 MB 的贴图也不卡；失败自动退回 IPC 读图）
      //   云端：图片仍走 IPC 读图（SSH 取回 base64）；视频不能直出，照旧当普通文件列在下边
      var med = (list2 || []).filter(function (x) { return !x.isDir && (isImg(x.name) || isVid(x.name)); });
      var medShow = isLocal ? med : med.filter(function (x) { return isImg(x.name); });
      var medGrid = medShow.slice(0, 60);                       // 预览上限 60 张，多出来的仍按文件列在下面
      var rest = (list2 || []).filter(function (x) { return x.isDir || medShow.indexOf(x) < 0; })
                              .concat(medShow.slice(60));
      if (medGrid.length) {
        var grid = mk('div', 'oa-thumb-grid');
        medGrid.forEach(function (it) {
          var full = isLocal ? (state.root || '').replace(/[\\/]+$/, '') + '\\' + it.name
                             : (state.root || '').replace(/\/+$/, '') + '/' + it.name;
          var isVideo = isVid(it.name);
          var card = mk('div', 'oa-thumb');
          card.setAttribute('data-full', full);
          var box = mk('div', 'oa-thumb-box');
          var ph = mk('div', 'oa-thumb-ph', isVideo ? '🎬' : '🖼');
          box.appendChild(ph);
          var cap = mk('div', 'oa-thumb-cap');
          cap.appendChild(mk('div', 'oa-thumb-name', it.name));
          var sizeTxt = mk('div', 'oa-thumb-size', (isVideo ? '🎬 ' : '🖼 ') + fmtSize(it.size));
          cap.appendChild(sizeTxt);
          card.appendChild(box); card.appendChild(cap);
          card.title = it.name + (isVideo ? '\n双击在面板里播放' : '\n双击看大图');
          // 懒加载缩略图 / 首帧（只给看得见的卡片取）
          var load1 = function () {
            if (disposed) return;
            if (isVideo) {
              if (!isLocal) return;                       // 云端视频不预览
              var vd = document.createElement('video');
              vd.className = 'oa-thumb-img'; vd.src = fileUrl(full);
              vd.preload = 'metadata'; vd.muted = true; vd.playsInline = true;
              vd.addEventListener('loadedmetadata', function () {
                if (disposed) return;
                // 抓一小段当封面（黑帧起头的素材也能看到画面）
                try { vd.currentTime = Math.min(0.3, (vd.duration || 0) / 2); } catch (e) { wbWarn(e) }
                var d = vd.duration || 0;
                if (d) {
                  sizeTxt.textContent = '🎬 ' + Math.floor(d / 60) + ':' +
                    String(Math.floor(d % 60)).padStart(2, '0') + ' · ' + fmtSize(it.size);
                }
              });
              vd.addEventListener('error', function () {
                box.innerHTML = ''; box.appendChild(mk('div', 'oa-thumb-ph', '🎬'));
              });
              box.innerHTML = ''; box.appendChild(vd);
              box.appendChild(mk('div', 'oa-thumb-play', '▶'));
            } else if (isLocal) {
              var im = document.createElement('img');
              im.className = 'oa-thumb-img'; im.loading = 'lazy'; im.src = fileUrl(full);
              im.addEventListener('error', function () {     // file:// 万一被拦 → 退回 IPC 读图
                if (disposed || !K.image) { box.innerHTML = ''; box.appendChild(mk('div', 'oa-thumb-ph', '⚠')); return; }
                Promise.resolve(K.image(full)).then(function (res) {
                  if (disposed) return;
                  if (res && res.ok) im.src = res.dataUrl;
                  else { box.innerHTML = ''; box.appendChild(mk('div', 'oa-thumb-ph', '⚠')); }
                }).catch(function () { box.innerHTML = ''; box.appendChild(mk('div', 'oa-thumb-ph', '⚠')); });
              });
              box.innerHTML = ''; box.appendChild(im);
            } else if (K.image) {
              Promise.resolve(K.image(full)).then(function (res) {
                if (disposed) return;
                if (res && res.ok) {
                  var im2 = document.createElement('img');
                  im2.src = res.dataUrl; im2.className = 'oa-thumb-img'; im2.loading = 'lazy';
                  box.innerHTML = ''; box.appendChild(im2);
                } else box.replaceChild(mk('div', 'oa-thumb-ph', '⚠'), ph);
              }).catch(function () {});
            }
          };
          if (window.IntersectionObserver) {
            var io2 = new IntersectionObserver(function (ents) {
              ents.forEach(function (en) { if (en.isIntersecting) { io2.disconnect(); load1(); } });
            });
            io2.observe(card);
          } else load1();
          card.addEventListener('click', function () {
            Array.prototype.forEach.call(list.querySelectorAll('.oa-thumb.sel'), function (r) { r.classList.remove('sel'); });
            card.classList.add('sel');
            if (isLocal) previewTo(full, it.name);          // ★ 单击缩略图 ⇒ 预览面板里摊开（图片/视频）
          });
          if (isLocal) {
            card.addEventListener('contextmenu', function (ev) {
              Array.prototype.forEach.call(list.querySelectorAll('.oa-thumb.sel'), function (r) { r.classList.remove('sel'); });
              card.classList.add('sel');
              openCtxMenu(ev, full, false, it.name, card);
            });
          }
          card.addEventListener('dblclick', function () {
            if (isVideo) {
              if (isLocal) bigVideo(fileUrl(full), it.name, full);   // 面板里直接播
              else onOpen(it);                                       // 云端：照旧下载 / 打开
              return;
            }
            if (isLocal) { bigImage(fileUrl(full), it.name, full); return; }
            if (K.image) {
              Promise.resolve(K.image(full)).then(function (res) {
                if (disposed) return;
                if (res && res.ok) bigImage(res.dataUrl, it.name);
                else showTip('图片读取失败：' + ((res && res.err) || ''), 5000);
              }).catch(function () {});
            }
          });
          grid.appendChild(card);
        });
        list.appendChild(grid);
      }
      if (!rest.length && medGrid.length) { applyLocated(); return; }

      rest.forEach(function (it) {
        var rowFull = (state.root || '').replace(/[\\/]+$/, '') + (isLocal ? '\\' : '/') + it.name;
        var row = mk('div', 'file-row oa-file-row' + (it.ign ? ' oa-file-ignored' : ''));
        row.setAttribute('data-full', rowFull);
        row.appendChild(mk('span', 'oa-file-ic', it.isDir ? '📁' : '📄'));
        row.appendChild(mk('span', 'oa-file-name', it.name));
        row.appendChild(mk('span', 'oa-file-size', it.isDir ? '' : fmtSize(it.size)));
        row.appendChild(mk('span', 'oa-file-time', fmtTime(it.mtime)));
        // ★2026-10-13★ 用户要求：**双击不再拿系统程序打开** —— 预览面板那排已经有「🖥 系统打开」，
        //   所以本地盘只提示"双击仍在预览里看"；云端（<客户> OA 没有预览面板）还是老话术。
        row.title = it.name + (it.isDir ? '\n双击进入'
          : (isLocal ? '\n双击仍在预览面板里看（要外部程序：用预览面板那排的 🖥）' : '\n双击打开 / 可拖到别的窗口'));
        if (!it.isDir && isLocal) {
          row.draggable = true;
          row.addEventListener('dragstart', function (ev) {
            // ★★ 必须先 preventDefault 再调主进程 startDrag ★★
            // 少了这一行，浏览器原生拖拽会和 Electron 的 webContents.startDrag 同时启动，
            // 原生层冲突会直接把整个工作台干掉（无堆栈、无日志，表现为"一拖就闪退"）。
            // 参照 site-folder 面板的正确写法。
            try { ev.preventDefault(); } catch (e) { wbWarn(e) }
            try { if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'copyMove'; } catch (e) { wbWarn(e) }
            var full = (state.root || '').replace(/[\\/]+$/, '') + '\\' + it.name;
            try {
              if (K && typeof K.dragStart === 'function') K.dragStart(full);
              else showTip('拖拽需重启一次工作台后生效', 4000);
            } catch (err) { wbWarn(err) }
          });
          row.addEventListener('dragend', function () { setTimeout(function () { try { window.focus(); } catch (e) { wbWarn(e) } }, 30); });
        }
        row.addEventListener('click', function () {
          Array.prototype.forEach.call(list.querySelectorAll('.oa-file-row.sel'), function (r) { r.classList.remove('sel'); });
          row.classList.add('sel');
          // ★ 单击文件（目录不算）⇒ 送到预览面板：图片 / 视频 / 各种文档 / PDF 都能看
          if (!it.isDir && isLocal) {
            previewTo((state.root || '').replace(/[\\/]+$/, '') + '\\' + it.name, it.name);
          }
        });
        // 右键菜单：盘符行（「此电脑」里的 D:）不算文件，不挂（它没有可删的路径）
        if (isLocal && !it.__drive) {
          row.addEventListener('contextmenu', function (ev) {
            Array.prototype.forEach.call(list.querySelectorAll('.oa-file-row.sel'), function (r) { r.classList.remove('sel'); });
            row.classList.add('sel');
            openCtxMenu(ev, rowFull, !!it.isDir, it.name, row);
          });
        }
        row.addEventListener('dblclick', function () {
          if (it.isDir) { onEnter(it); return; }
          if (IMG_RE.test(it.name) && K.image) {
            var full = isLocal ? (state.root || '').replace(/[\\/]+$/, '') + '\\' + it.name
                               : (state.root || '').replace(/\/+$/, '') + '/' + it.name;
            if (isLocal) {
              bigImage(fileUrl(full), it.name, full);          // 本地直出（失败自动退回 IPC 读图）
            } else {
              // 2026-10-21：临时缓存统一收到 <临时目录> 盘只剩临时/Junction，核心已迁 <盘根>:\DSH）
              var tmp = '<临时目录>';
              Promise.resolve(K.download ? K.download(full, tmp) : null).then(function (dd) {
                if (dd && dd.ok && K.image) {
                  Promise.resolve(K.image(dd.local)).then(function (res) {
                    if (res && res.ok) bigImage(res.dataUrl, it.name + '（云端已缓存本地）'); else showTip('图片读取失败', 5000);
                  });
                } else showTip('云端图片下载失败：' + ((dd && dd.err) || ''), 5000);
              });
            }
            return;
          }
          // ★2026-10-13★ 双击**不许再拉起系统程序**（用户原话：不需要双击用系统打开了，因为预览面板有系统打开了）：
          //   本地盘上单击已经把文件递到预览面板（见上面的 click）⇒ 双击只是"再确认一次预览"，什么都不做；
          //   场景里没有预览面板、或不是本地盘（<客户> OA 只有 file 面板）⇒ previewTo 返回 false，照旧 onOpen。
          if (isLocal && previewTo((state.root || '').replace(/[\\/]+$/, '') + '\\' + it.name, it.name)) return;
          onOpen(it);
        });
        list.appendChild(row);
      });
      applyLocated();
    }

    // ★ drives 模式：「此电脑」盘符列表（C / D / E / F）—— 只有场景 json 配了 drives 时才会走到这儿
    function setRootLabel(txt) {
      try {
        if (pathTag.childNodes && pathTag.childNodes.length && pathTag.childNodes[0].nodeType === 3) {
          pathTag.childNodes[0].nodeValue = String(txt);
        } else {
          pathTag.insertBefore(document.createTextNode(String(txt)), pathTag.firstChild || null);
        }
      } catch (e) { wbWarn(e) }
    }
    function showDrives() {
      if (!DRIVES) return;
      state.atDrives = true; state.root = '';
      if (ignBtn) ignBtn.style.display = 'none';   // 「此电脑」是盘符列表，跟 .gitignore 无关
      setRootLabel('此电脑');
      pathTagExt.textContent = ''; pathTagExt.style.display = 'none';
      pathTag.classList.remove('deep'); pathTag.style.maxWidth = '';
      pathTag.title = 'C / D / E / F 盘（双击进入某个盘）';
      pathTagExt.title = pathTag.title;
      if (sub) sub.textContent = '';
      var items = DRIVES.map(function (L) { return { name: L + ':', isDir: true, __drive: L }; });
      rows(items, function () { /* 盘符不是文件，单击只选中 */ }, function (it) { load(it.__drive + ':\\'); });
      // 容量：主进程 statfs 只读数字（零子进程）⇒ 异步补到每行右边
      try {
        var S = window.app && window.app.sys;
        if (S && S.disks) Promise.resolve(S.disks()).then(function (r) {
          if (disposed || !state.atDrives || !r || !Array.isArray(r.drives)) return;
          var map = {};
          r.drives.forEach(function (d) { map[String(d.drive || '').toUpperCase()] = d; });
          var gbOf = function (n) {
            if (!n) return '0';
            return (n >= 1073741824) ? (Math.round(n / 1073741824) + ' GB') : (Math.round(n / 1048576) + ' MB');
          };
          Array.prototype.forEach.call(list.querySelectorAll('.oa-file-row'), function (rowEl) {
            var nm = rowEl.querySelector('.oa-file-name');
            var sz = rowEl.querySelector('.oa-file-size');
            if (!nm || !sz) return;
            var d = map[String(nm.textContent || '').toUpperCase()];
            if (!d) return;
            if (d.ok) {
              var tm = rowEl.querySelector('.oa-file-time');
              var tip = '已用 ' + d.percent + '% · 可用 ' + gbOf(d.free) + ' / 总量 ' + gbOf(d.total);
              // 62px 的"大小"格装不下两句 ⇒ 只留「可用」，总量塞进 96px 的"时间"格（都 nowrap，别三行折行）
              sz.textContent = gbOf(d.free) + ' 可用';
              sz.style.whiteSpace = 'nowrap'; sz.title = tip;
              if (tm) { tm.textContent = '共 ' + gbOf(d.total); tm.style.whiteSpace = 'nowrap'; tm.title = tip; }
            } else { sz.textContent = '不可用'; sz.style.whiteSpace = 'nowrap'; sz.title = String(d.err || ''); }
          });
        }).catch(function () { /* 读不到容量不影响浏览 */ });
      } catch (e) { wbWarn(e) }
    }

    function load(p) {
      if (isLocal) {
        // ★ drives 模式：p 空 / '::drives' ⇒ 停在「此电脑」；进盘 ⇒ 把"根"换成该盘盘根（↑ 上级到盘根再回此电脑）
        if (DRIVES && (!p || p === '::drives')) { showDrives(); return; }
        if (DRIVES) { var drPre = driveRootOf(p); if (drPre) LOCAL_ROOT = drPre; }
        Promise.resolve(K.filesLocal ? K.filesLocal(p, { showIgnored: !!state.showIgnored }) : null).then(function (r) {
          if (disposed) return;
          if (!r || r.ok === false) { list.innerHTML = ''; list.appendChild(mk('div', 'oa-file-empty', '无法读取：' + ((r && r.err) || ''))); return; }
          state.root = r.base || p || '';
          // 标题行的「已忽略 N」开关：仓库里有被忽略条目才出现；点开状态下换成提示语
          var ignN = Number(r.ignored || 0);
          if (ignBtn) {
            ignBtn.style.display = ignN ? '' : 'none';
            ignBtn.textContent = state.showIgnored ? ('已忽略 ' + ignN + ' · 显示中') : ('已忽略 ' + ignN);
            ignBtn.classList.toggle('on', !!state.showIgnored);
            ignBtn.title = ignTipl();
          }
          state.atDrives = false;
          if (DRIVES) { var drNow = driveRootOf(state.root); if (drNow) { LOCAL_ROOT = drNow; setRootLabel(drNow.slice(0, 2)); } }
          // ★ 绿色路径标签 = 当前文件夹（相对项目根显示；太长压中间）+ 子路径小字保留完整相对路径
          var ROOTN = normWin(LOCAL_ROOT);
          var curFull = normWin(state.root) || LOCAL_ROOT;
          var inRoot = (curFull.toLowerCase() === ROOTN.toLowerCase())
                    || (curFull.toLowerCase().indexOf(ROOTN.toLowerCase() + '\\') === 0);
          if (inRoot && curFull.length > ROOTN.length) {
            pathTagExt.textContent = '\\' + shortPath(curFull, LOCAL_ROOT, 30);
            pathTagExt.style.display = '';
            pathTag.style.maxWidth = '76%';
            pathTag.classList.add('deep');
            pathTag.title = '当前文件夹：' + curFull + '\n点击复制这个路径';
            pathTagExt.title = pathTag.title;
            if (sub) sub.textContent = '\\ ' + curFull.slice(ROOTN.length).replace(/^[\\/]+/, '');
          } else if (inRoot) {
            pathTagExt.textContent = '';
            pathTagExt.style.display = 'none';
            pathTag.style.maxWidth = '';
            pathTag.classList.remove('deep');
            pathTag.title = (DRIVES ? '当前盘根：' + curFull : '场景根目录：' + DISP_ROOT) + '\n点击复制';
            if (sub) sub.textContent = '';
          } else {
            /* 跑到项目根之外（本地栏理论上进不去，兜底别显示错路径） */
            pathTagExt.textContent = curFull;      /* 直接覆盖整条标签文字 */
            pathTagExt.style.display = '';
            pathTag.style.maxWidth = '76%';
            pathTag.classList.remove('deep');
            pathTag.title = '当前文件夹（不在项目根内）：' + curFull + '\n点击复制这个路径';
            pathTagExt.title = pathTag.title;
            if (sub) sub.textContent = '';
          }
          // ★ 藏掉 macOS / Windows 的元数据垃圾（2026-09-26 用户实测踩到）：
          //   `._xxx.png` = AppleDouble（**正好 4096B、名字像图其实不是图**，点了预览必然"破图"，害人误判成面板坏了）；
          //   `.DS_Store` / `Thumbs.db` / `desktop.ini` 同理。别的点开头的文件（.env / .gitignore）照样显示。
          var JUNK_META = /^(\._|\.DS_Store$|Thumbs\.db$|desktop\.ini$)/i;
          var rsLocal = (r.rows || []).filter(function (it) { return !JUNK_META.test(it.name); });
          rows(rsLocal, function (it) {
            var full = state.root.replace(/[\\/]+$/, '') + '\\' + it.name;
            try { if (K.openPath) K.openPath(full); } catch (err) { wbWarn(err) }
          }, function (it) { load(state.root.replace(/[\\/]+$/, '') + '\\' + it.name); });
        }).catch(function (e) { showTip('读取异常：' + e.message, 5000); });
      } else {
        Promise.resolve(K.files ? K.files(p) : null).then(function (r) {
          if (disposed) return;
          if (!r || r.ok === false) { list.innerHTML = ''; list.appendChild(mk('div', 'oa-file-empty', '无法读取：' + ((r && r.err) || ''))); return; }
          state.root = r.base || p || '';
          if (state.cpath) state.cpath.textContent = state.root + (r.real ? '' : '（缓存）');
          var rs = (r.rows || []).slice();
          var parts = String(state.root).replace(/\/+$/, '').split('/').filter(Boolean);
          if (parts.length) rs = [{ name: '..', isDir: true, size: 0, mtime: 0, __up: true }].concat(rs);
          rows(rs, function (it) {
            var full = state.root.replace(/\/+$/, '') + '/' + it.name;
            var isText = /\.(txt|log|json|md|js|css|html|vue|sh|conf|yml|yaml|sql|env)$/i.test(it.name);
            if (isText && K.code && K.code.read) {
              Promise.resolve(K.code.read(full)).then(function (c) {
                var txt = (c && (c.content || c.text)) || (typeof c === 'string' ? c : '');
                if (!txt) { showTip('无法预览：' + full, 5000); return; }
                var box = mk('div', 'oa-file-preview');
                var b2 = mk('div', 'oa-file-preview-hd');
                var cl = mk('span', 'oa-file-preview-x', '关闭 ✕');
                cl.addEventListener('click', function () { box.remove(); });
                b2.appendChild(mk('span', null, full)); b2.appendChild(cl);
                box.appendChild(b2); box.appendChild(mk('pre', null, String(txt).slice(0, 20000)));
                pane.appendChild(box);
              });
            } else if (K.download) {
              var dir = '<资料库>';
              showTip('下载中：' + full);
              Promise.resolve(K.download(full, dir)).then(function (res) {
                if (res && res.ok) { showTip('✓ 已下载：' + res.local, 4000); try { if (K.openPath) K.openPath(res.local); } catch (err) { wbWarn(err) } }
                else showTip('✗ 下载失败：' + ((res && res.err) || ''), 6000);
              });
            } else showTip('无法处理：' + full, 4000);
          }, function (it) {
            if (it.__up) {
              var cp = String(state.root).replace(/\/+$/, '');
              var j = cp.lastIndexOf('/');
              load(j > 0 ? cp.slice(0, j) : '/');
              return;
            }
            load(state.root.replace(/\/+$/, '') + '/' + it.name);
          });
        }).catch(function (e) { showTip('读取异常：' + e.message, 5000); });
      }
    }
    // 定位到某个文件：只服务本地栏。先把父目录列出来，rows() 画完后 applyLocated 选中并滚到可见。
    //   Git 面板双击「直接看文件内容」时调它；普通 open(目录) 的语义不变。
    function locate(full) {
      if (!isLocal) return false;
      var f = normWin(full);
      if (!f) return false;
      var i = f.lastIndexOf('\\');
      if (i < 1) return false;
      var dir = f.slice(0, i);
      if (/^[A-Za-z]:$/.test(dir)) dir += '\\';
      state.want = f;
      clearTimeout(wantTimer);
      wantTimer = setTimeout(function () { state.want = ''; }, 8000);
      // 树形列表：目标在当前树根内 ⇒ 重画树根并逐级展开父目录，把文件选中；
      //   不在树根内（例如刚停在「此电脑」）⇒ 以文件父目录为树根，仍然用树展示。
      if (treeMode) {
        var tr = normWin(state.root);
        if (tr && f.toLowerCase().indexOf(tr.toLowerCase() + '\\') === 0) {
          // 树已经画好 ⇒ 直接沿现有节点展开父目录，不重载树根（别的展开分支不会被收掉）
          if (list.querySelector('.oa-file-tree-row')) { revealTreeWant(); return true; }
          load(tr); return true;
        }
      }
      load(dir);
      return true;
    }
    return { side: side, load: load, locate: locate };
  }

  var panes = [];
  if (ONLY !== 'cloud') panes.push(makePane('local'));
  if (ONLY !== 'local') panes.push(makePane('cloud'));
  // （原先这里误建了一个本地栏且未隐藏，导致云端面板出现两个窗口 —— 已删除）

  // 初始化
  setTimeout(function () {
    if (disposed) return;
    panes.forEach(function (p) {
      if (p.side !== 'local') { p.load('/opt/langchen_oa'); return; }
      // ★2026-11-11★ 文件面板跟着「当前项目」走（面板写 followProject:true 才生效）：
      //   先问主进程"现在钉的是哪个项目"，有就打开它的根目录；问不到 / 没开这个功能 ⇒ 照旧停在「此电脑」。
      var follow = !!(meta && meta.followProject) && window.app && typeof window.app.sceneProjects === 'function';
      if (!follow) { p.load(DRIVES ? '::drives' : DISP_ROOT); return; }
      Promise.resolve(window.app.sceneProjects(meta.scenario, '')).then(function (r) {
        if (disposed) return;
        var cur = r && r.ok && r.current;
        p.load((cur && cur.root) || (DRIVES ? '::drives' : DISP_ROOT));
      }).catch(function () { if (!disposed) p.load(DRIVES ? '::drives' : DISP_ROOT); });
    });
  }, 10);

  // 2026-10-20（宿主：预览首页点文件夹 ⇒ 让这块文件管理跳过去）—— 对外挂一个极小的 API：
  //   预览面板（view）用 window.__kunFiles[面板id].open(路径) 调；同一个文档里，不需要新 IPC。
  //   2026-11-17 加 locate(文件路径)：Git 面板双击「直接看文件内容」时，翻到父目录并选中那一行。
  //   ⚠ 面板重建（⟳）必须把旧的那份删掉，否则预览会调到已经 dispose 的旧闭包。
  try {
    var myId = String((meta && meta.id) || '');
    window.__kunFiles = window.__kunFiles || {};
    window.__kunFiles[myId] = {
      open: function (p) {
        if (disposed || !p) return false;
        var lp = panes.filter(function (x) { return x.side === 'local'; })[0];
        if (!lp) return false;
        lp.load(p); return true;
      },
      locate: function (p) {
        if (disposed || !p) return false;
        var lp = panes.filter(function (x) { return x.side === 'local'; })[0];
        if (!lp || !lp.locate) return false;
        return lp.locate(p);
      }
    };
  } catch (e) { wbWarn(e) }

  return function () {
    disposed = true;
    closeAnyCtx();          // 右键菜单挂在 body 上，面板换场景时要跟着收走
    try {
      var id2 = String((meta && meta.id) || '');
      if (window.__kunFiles && window.__kunFiles[id2]) delete window.__kunFiles[id2];
    } catch (e) { wbWarn(e) }
  };
};
