// 渲染分区 · devfiles（从 renderers.js 拆出 · 2026-11-27 · M2）
//
// 本组面板：file · review-files · review-doc
// 为什么按领域一个文件：renderers.js 已 2.9 万行，改一个面板就是一整文件 diff；
//   同领域的面板一起改、一起 review、一起回滚，比一个类型一个碎文件好找。
//
// ⚠ 本文件**不声明** var renderers = {}（那是 renderers.js 的活），只往上面挂 type；
// ⚠ 顶层声明一律 function，不用 const/let —— ⟳ 会带时间戳重复加载本文件，重复声明会直接报错；
// ⚠ 加载顺序：renderers.js 在前（建对象 + 共享 helper），本文件在后（挂 type）。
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

// =====================================================================================
// 场景「自我复盘」（self-review）：右上角浏览 <盘根>:\DSH\自我复盘（md 文档树，可读写）
//                                 左上角大窗「单击即预览」（渲染 md + 跟读目录内相对链接）
// -------------------------------------------------------------------------------------
// 为什么另写一对面板，不复用现成的 file / site-folder：
//   1) file 面板单击 = 交给系统程序打开，且只认图/视频；md 是纯文本，这里要的是"单击 = 在左窗渲染"；
//   2) site-folder 的路径夹死在 SITE_DIR，预览走静态服务器（md 会被当纯文本吐出来）→ 不满足"渲染 md"；
//   3) 本场景就这两个面板互相配合：桥接用一个挂在 window 上的小对象 __SR + 两个自定义事件即可，
//      不碰别的场景，也不改 HARNESS_PIN_JS / styles 里任何既有规则。
// 数据来源：主进程 app.review（根＝REVIEW_DIR，路径夹在该目录内；读 / 写 / 新建 / 改名 / 删除进 .回收站）。
// =====================================================================================
var SR_LABEL = ((window.app && window.app.paths && window.app.paths.reviewDir) || '自我复盘');
var SR_LAST_KEY = 'sr:self-review:last';   // 记住上次看的文档（按场景分区；切场景/重启后自动恢复）

// ---------- 小工具（都带 sr 前缀，避免和工作台里的同名函数打架）----------
function srEsc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
// 行内元素：`code` / **粗** / *斜* / ~~删~~ / [文字](链接)
function srInline(s) {
  var t = srEsc(s);
  t = t.replace(/`([^`]+)`/g, '<code>$1</code>');
  t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  t = t.replace(/(^|[^*\w])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  t = t.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  t = t.replace(/\[([^\]]*)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>');
  return t;
}
// 迷你 Markdown → HTML：标题 / 粗斜删 / 行内码 / 围栏码 / 有序无序表 / 复选框 / 表格 / 引用 / 分割线 / 链接
// （够用即止：档案与知识库这几篇就是标题 + 列表 + 表格 + 引用，不为它引入第三方库）
function srMd(src) {
  var lines = String(src == null ? '' : src).replace(/\r\n?/g, '\n').split('\n');
  var html = [], i = 0, listOpen = false, para = [];
  function flushPara() {
    if (para.length) { html.push('<p>' + srInline(para.join(' ')) + '</p>'); para = []; }
  }
  function closeList() { if (listOpen) { html.push('</ul>'); listOpen = false; } }
  function cells(s) {
    return s.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map(function (c) { return c.trim(); });
  }
  while (i < lines.length) {
    var ln = lines[i];
    // 围栏代码块
    if (/^\s*(```|~~~)/.test(ln)) {
      flushPara(); closeList();
      var body = [], j = i + 1;
      while (j < lines.length && !/^\s*(```|~~~)\s*$/.test(lines[j])) { body.push(lines[j]); j++; }
      html.push('<pre class="sr-code"><code>' + srEsc(body.join('\n')) + '</code></pre>');
      i = j + 1; continue;
    }
    // 表格：本行含 | 且下一行是 |---| 分隔行
    if (ln.indexOf('|') >= 0 && i + 1 < lines.length && /^\s*\|?[\s:|-]*-[\s:|-]*\|/.test(lines[i + 1])) {
      flushPara(); closeList();
      var head2 = cells(ln), trs = [], k = i + 2;
      while (k < lines.length && lines[k].trim() && lines[k].indexOf('|') >= 0) { trs.push(cells(lines[k])); k++; }
      html.push('<table class="sr-tb"><thead><tr>' + head2.map(function (c) { return '<th>' + srInline(c) + '</th>'; }).join('') +
        '</tr></thead><tbody>' + trs.map(function (r) {
          return '<tr>' + r.map(function (c) { return '<td>' + srInline(c) + '</td>'; }).join('') + '</tr>';
        }).join('') + '</tbody></table>');
      i = k; continue;
    }
    var h = ln.match(/^(#{1,6})\s+(.*)$/);
    if (h) { flushPara(); closeList(); html.push('<' + 'h' + h[1].length + '>' + srInline(h[2]) + '</h' + h[1].length + '>'); i++; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(ln)) { flushPara(); closeList(); html.push('<hr>'); i++; continue; }
    if (/^\s*>/.test(ln)) {
      flushPara(); closeList();
      var qb = [], m = i;
      while (m < lines.length && /^\s*>/.test(lines[m])) { qb.push(lines[m].replace(/^\s*>\s?/, '')); m++; }
      html.push('<blockquote>' + srMd(qb.join('\n')) + '</blockquote>');
      i = m; continue;
    }
    var li = ln.match(/^\s*[-*+]\s+(.*)$/);
    if (li) {
      flushPara();
      if (!listOpen) { html.push('<ul>'); listOpen = true; }
      var t = li[1], box = '', cb = t.match(/^\[( |x|X)\]\s+(.*)$/);
      if (cb) { box = '<span class="sr-cb">' + (cb[1].toLowerCase() === 'x' ? '☑' : '☐') + '</span> '; t = cb[2]; }
      html.push('<li>' + box + srInline(t) + '</li>');
      i++; continue;
    }
    var oli = ln.match(/^\s*\d+[.)]\s+(.*)$/);
    if (oli) {
      flushPara();
      if (!listOpen) { html.push('<ul class="sr-ol">'); listOpen = true; }
      html.push('<li>' + srInline(oli[1]) + '</li>');
      i++; continue;
    }
    if (!ln.trim()) { flushPara(); closeList(); i++; continue; }
    para.push(ln.trim()); i++;
  }
  flushPara(); closeList();
  return html.join('\n');
}
// 相对路径解析：支持 ./ 与 ../（文档里的相对链接、目录名都用它）
function srJoin(dir, p) {
  var s = String(p == null ? '' : p).replace(/\\/g, '/');
  try { s = decodeURIComponent(s); } catch (e) { wbWarn(e) }
  if (/^[a-zA-Z]:/.test(s)) return s.replace(/^[a-zA-Z]:[\\/]*/, '').replace(/\\/g, '/');   // 绝对路径 → 归一到"相对根"
  s = s.replace(/^\.\//, '');
  var parts = String(dir || '').split('/').filter(Boolean);
  s.split('/').forEach(function (seg) {
    if (!seg || seg === '.') return;
    if (seg === '..') parts.pop(); else parts.push(seg);
  });
  return parts.join('/');
}
function srParent(rel) {
  var p = String(rel || '').split('/').filter(Boolean);
  p.pop();
  return p.join('/');
}
function srSize(n) {
  var v = Number(n) || 0;
  if (v < 1024) return v + ' B';
  if (v < 1048576) return (v / 1024).toFixed(v < 10240 ? 1 : 0) + ' KB';
  return (v / 1048576).toFixed(1) + ' MB';
}
function srTime(t) {
  var n = Number(t) || 0;
  if (!n) return '';
  var d = new Date(n * 1000), p = function (x) { return (x < 10 ? '0' : '') + x; };
  return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
// 主进程里"用系统程序打开 / 在资源管理器里显示"的接口名按存在性探测，避免写错名字静默失效
function srOpenPath(p) {
  var k = window.app || {}, a = k.app || {}, o = k.oa || {};
  var fn = a.openPath || o.openPath;
  if (typeof fn !== 'function') return false;
  try { fn(p); return true; } catch (e) { return false; }
}
function srRevealPath(p) {
  var k = window.app || {}, a = k.app || {}, o = k.oa || {};
  var fn = a.revealPath || o.openFolder;
  if (typeof fn !== 'function') return false;
  try { fn(p); return true; } catch (e) { return false; }
}
function srCopy(text) {
  try {
    var ta = document.createElement('textarea');
    ta.value = String(text == null ? '' : text);
    ta.style.position = 'fixed'; ta.style.left = '-9999px'; ta.style.top = '0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, ta.value.length);
    var ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch (e) { return false; }
}
function srFull(rel) { return SR_LABEL + '\\' + String(rel || '').replace(/\//g, '\\'); }
// 复盘镜像的**绝对路径**：根目录就是 SR_LABEL 本身（不带结尾反斜杠），窗口二标题行 / ⧉ 都用它
function srAbs(rel) { return rel ? srFull(rel) : SR_LABEL; }
// 操作提示（「✓ 已复制…」）并进**标题行**（用户要求）：原来挂在内容区底部，空着时也占一排（21px），
// 看着就像一条很粗的下边框、正文永远碰不到下沿。拿不到标题行时才退回内容区。
function srTipIn(head, body, before) {
  var t = el('span', 'sr-tip sr-head-tip');
  if (head) { if (before && before.parentNode === head) head.insertBefore(t, before); else head.appendChild(t); }
  else body.appendChild(t);
  var timer = 0;
  return function (msg, ms) {
    t.textContent = msg || '';
    t.title = msg || '';
    if (timer) clearTimeout(timer);
    if (msg && ms) timer = setTimeout(function () { t.textContent = ''; t.title = ''; }, ms);
  };
}

// ---------- 左上「文档预览」的文件分流（★2026-10-11★ 用户要求：预览能力从"只能看 md"扩到"能预览的全部文件"）----------
// 判据只看**扩展名**，并且判在渲染层（不在主进程）：
//   ① 主进程的 review:read 对**任何**文件都会回 utf8 正文（它只是额外标了个 text 标志），
//      "该不该按文本读"必须在这儿先判断 —— 否则 PDF / 图片会被当文本读成一屏乱码；
//   ② 判在渲染层 = 不用动 main.js = 改完 ⟳ 就生效，不用重启 GUI。
// 四类去处：
//   md / text        → 左窗自己渲染（md 走 srMd；txt/json/js/csv/log… 按原文 <pre> 显示）
//   image/video/audio/pdf/html → **整块交给通用预览渲染器**（renderers.view）：
//                      滚轮缩放、播放条、内核 PDF 阅读器、HTML 内嵌渲染都在它那儿，本场景一行都不重复写
//   opaque（docx/xlsx/pptx/zip/psd…）→ 内核渲染不了 ⇒ 明确提示卡 + 「用系统默认程序打开」按钮（不白屏、不静默失败）
//   认不出扩展名的    → 先按文本读，正文里出现 NUL/大量坏字符再退回"打不开"卡片（无后缀、.sample 这类）
var SR_EXT_TEXT = ['md', 'markdown', 'mdx', 'txt', 'text', 'json', 'jsonl', 'jsonc', 'ndjson', 'csv', 'tsv', 'log',
  'ini', 'cfg', 'conf', 'env', 'yaml', 'yml', 'toml', 'xml', 'srt', 'ass', 'vtt',
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'vue', 'css', 'scss', 'less', 'sql', 'py', 'ps1', 'psm1', 'bat', 'cmd',
  'sh', 'rb', 'go', 'rs', 'java', 'c', 'h', 'cpp', 'hpp', 'cs', 'php', 'lua', 'typ', 'sample'];
var SR_EXT_HTML = ['html', 'htm', 'xhtml'];
var SR_EXT_IMAGE = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico', 'avif'];
var SR_EXT_VIDEO = ['mp4', 'webm', 'mov', 'mkv', 'm4v', 'avi'];
var SR_EXT_AUDIO = ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg'];
// ★2026-10-13★ Office / WPS 文档单独成一类（以前算 opaque、只给提示卡）：
//   现在交给通用预览渲染器 → 主进程借本机 Office 转成 PDF → 内核 PDF 阅读器内嵌显示。
//   留在 SR_EXT_OPAQUE 里的只剩"真的没法在面板里看"的：压缩包、PSD、可执行文件、数据库、镜像、APK。
var SR_EXT_OFFICE = ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'rtf', 'odt', 'ods', 'odp', 'wps', 'et', 'dps'];
var SR_EXT_OPAQUE = ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'psd', 'ai', 'exe', 'dll', 'msi', 'db', 'sqlite', 'bin', 'iso', 'apk'];
function srExtOf(p) {
  var m = /\.([A-Za-z0-9]+)$/.exec(String(p || '').trim());
  return m ? m[1].toLowerCase() : '';
}
function srKindOf(p) {
  var e = srExtOf(p);
  if (!e) return 'maybe-text';                       // 无后缀：先按文本试
  if (e === 'md' || e === 'markdown' || e === 'mdx') return 'md';
  if (SR_EXT_HTML.indexOf(e) >= 0) return 'html';    // HTML：看渲染效果（不是当源码看）
  if (SR_EXT_IMAGE.indexOf(e) >= 0) return 'image';
  if (SR_EXT_VIDEO.indexOf(e) >= 0) return 'video';
  if (SR_EXT_AUDIO.indexOf(e) >= 0) return 'audio';
  if (e === 'pdf') return 'pdf';
  if (SR_EXT_OFFICE.indexOf(e) >= 0) return 'office';   // Word/Excel/PPT：转 PDF 后内嵌显示
  if (SR_EXT_TEXT.indexOf(e) >= 0) return 'text';
  if (SR_EXT_OPAQUE.indexOf(e) >= 0) return 'opaque';
  return 'maybe-text';
}
// 二进制嗅探（只给"认不出扩展名"的文件用）：NUL 字节 = 一定是二进制；坏字符（U+FFFD，utf8 解不开的字节）
// 占比超过 5% 也算。真文本（哪怕是 GBK 的老笔记变成坏字符）不会满屏 NUL。
function srLooksBinary(text) {
  var s = String(text == null ? '' : text);
  if (!s) return false;
  if (s.indexOf('\u0000') >= 0) return true;
  var bad = (s.match(/\uFFFD/g) || []).length;
  return bad > 0 && bad / s.length > 0.05;
}
// 文件树里的小图标：一眼分清"点了会出图 / 会播 / 会渲染 / 打不开"
function srRowIcon(name) {
  var k = srKindOf(name);
  if (k === 'md') return '📄';
  if (k === 'image') return '🖼';
  if (k === 'video') return '🎞';
  if (k === 'audio') return '🔊';
  if (k === 'pdf') return '📕';
  if (k === 'office') return '📘';                   // Word/Excel/PPT：点开会在预览里转成 PDF
  if (k === 'html') return '🌐';
  if (k === 'text' || k === 'maybe-text') return '📃';
  return '🧩';                                       // opaque：要交给系统程序打开
}

renderers['review-files'] = function (body, meta, head) {
  var K = (window.app && window.app.review) || null;
  body.classList.add('sr-wrap');

  var curRel = '', rowsCache = [], picked = '', disposed = false, seq = 0;

  // 功能按键（⌂ ↑ ⟳ ⧉）+ 面包屑全部并进**标题行**，排在标题「自我复盘 · 文档」后面 —— 三排压成一排：
  // 第二排的根路径与标题重复、面包屑根段「自我复盘」也重复（用户要求「重复的不显示」），
  // 「只读」徽标同样去掉了。拿不到标题行时退回内容区顶部（.sr-bar），保证单独渲染也能用。
  var bRoot = el('button', 'sr-btn', '⌂'); bRoot.type = 'button'; bRoot.title = '回到根目录';
  var bUp = el('button', 'sr-btn', '↑'); bUp.type = 'button'; bUp.title = '上一级';
  var bRe = el('button', 'sr-btn', '⟳'); bRe.type = 'button'; bRe.title = '重新读取目录';
  var bCp = el('button', 'sr-btn', '⧉'); bCp.type = 'button'; bCp.title = '复制当前文件夹的完整路径';
  var bNew = el('button', 'sr-btn', '＋'); bNew.type = 'button'; bNew.title = '在当前目录新建文档或文件夹';
  var bTrash = el('button', 'sr-btn', '♻'); bTrash.type = 'button'; bTrash.title = '回收站：恢复或彻底删除';
  var bOpenDir = el('button', 'sr-btn', '📂'); bOpenDir.type = 'button'; bOpenDir.title = '在资源管理器里打开当前文件夹';
  var RO_NOTE = '这里是自我复盘的本地文档库：可直接新建 / 编辑 / 重命名 / 删除（删除进 .回收站，可恢复）。'
    + '如果这个目录同时被外部档案同步，外部改动仍可能覆盖这里。';

  // 当前文件夹的**完整路径**：并进标题行显示，可拖选、也可单击复制（用户要求）。
  var fpath = el('span', 'sr-fpath');
  fpath.title = '当前文件夹的完整路径（单击复制）';
  if (head) {
    head.classList.add('sr-head', 'sr-head-files');
    var acts = el('div', 'file-head-acts sr-head-acts');
    acts.appendChild(bRoot); acts.appendChild(bUp); acts.appendChild(bRe); acts.appendChild(bCp);
    acts.appendChild(bNew); acts.appendChild(bTrash); acts.appendChild(bOpenDir);
    // 2026-12-02（用户）：面板标题行不放文字说明 —— 原来的 .panel-sub 已由 makePanel 停掉，不再处理。
    // 插到**标题之后**（同 makePanel 里 AI 面板「展开」箭头的写法）：徽标 → 标题 → 路径 → 提示 → 按键
    var titleEl = head.querySelector('.panel-title');
    if (titleEl) { head.insertBefore(fpath, titleEl.nextSibling); head.insertBefore(acts, fpath.nextSibling); }
    else { head.appendChild(fpath); head.appendChild(acts); }
  } else {
    var bar = el('div', 'sr-bar');
    bar.appendChild(bRoot); bar.appendChild(bUp); bar.appendChild(bRe); bar.appendChild(bCp);
    bar.appendChild(bNew); bar.appendChild(bTrash); bar.appendChild(bOpenDir);
    body.appendChild(bar);
    body.appendChild(fpath);
  }

  var list = el('div', 'sr-list');
  list.title = RO_NOTE;
  body.appendChild(list);

  var tip = srTipIn(head, body, acts);

  // 路径文字 = 当前文件夹的绝对路径（根目录不带结尾反斜杠）。不再印面包屑：路径本身就是"具体位置"，
  // 窄面板里两套并排也放不下；回根 / 上一级仍有 ⌂ ↑。
  function paintPath() {
    var abs = srAbs(curRel);
    fpath.textContent = abs;
    fpath.title = abs + '　（单击复制）';
  }

  function rowOf(r) {
    var rel = curRel ? curRel + '/' + r.name : r.name;
    var ic = r.isDir ? '📁' : srRowIcon(r.name);
    var row = el('div', 'sr-row' + (rel === picked ? ' on' : ''));
    row.appendChild(el('span', 'sr-ic', ic));
    row.appendChild(el('span', 'sr-name', r.name));
    row.appendChild(el('span', 'sr-meta', r.isDir ? '' : srSize(r.size)));
    var more = el('button', 'sr-row-more', '⋯');
    more.type = 'button';
    more.title = '管理这一项：重命名 / 删除 / 在资源管理器显示';
    more.addEventListener('click', function (ev) {
      ev.stopPropagation();
      openRowMenu(rel, r);
    });
    row.appendChild(more);
    row.title = r.isDir ? (rel + '　单击进入') : (rel + '　单击＝在左边预览');
    // ★2026-10-11★ 单击 = **一律**送到左边预览（用户要求"右边库点击直接预览"）。
    //   以前这里有个 `r.text` 条件：图片/视频/PDF 这些非文本会被判成"预览不了"直接丢给系统程序打开，
    //   于是"单击"在不同类型上行为不一致。现在一律预览，能不能内嵌由左边那块的分类来决定
    //   （打不开的格式它会给出提示 + 「用系统默认程序打开」按钮，不会白屏）。
    // ★2026-10-13★ 用户又要求：**单击、双击、怎么点都只在左边预览**，别再拿系统程序打开。
    //   原来双击那条 `dblclick` 会直接 shell.openPath 拉起 Word/图片查看器 —— 单击已经预览了，
    //   双击再弹一个外部窗口纯属碍事。⇒ 删掉 dblclick，只留 click 一条路：
    //   双击本来就会先触发两次 click，效果一样是"在左边预览"，行为彻底统一。
    //   「用系统默认程序打开」现在只有**左边预览面板工具栏上那一个入口**（🖥），不会误触。
    function pick() {
      if (r.isDir) { load(rel); return; }
      picked = rel;
      paintRows();
      var br = window.__SR;
      if (br && typeof br.open === 'function') { br.open(rel, r.name, r.size, r.mtime); return; }
      // 预览面板不在（理论上不会发生）：退回"用系统程序打开"，不静默什么都不做
      tip('预览面板不在，已交给系统程序打开：' + r.name, 3500);
      if (!srOpenPath(srFull(rel))) tip('打不开：主进程没有 openPath', 4000);
    }
    row.addEventListener('click', pick);
    return row;
  }

  function paintRows() {
    list.innerHTML = '';
    var rows = rowsCache;
    if (curRel) {
      var up = el('div', 'sr-row sr-up');
      up.appendChild(el('span', 'sr-ic', '↰'));
      up.appendChild(el('span', 'sr-name', '..'));
      up.title = '上一级';
      up.addEventListener('click', function () { load(srParent(curRel)); });
      list.appendChild(up);
    }
    if (!rows.length) { list.appendChild(el('div', 'sr-empty', '（空目录）')); return; }
    rows.forEach(function (r) { list.appendChild(rowOf(r)); });
  }

  // ---------- 文档管理：新建 / 重命名 / 删除 / 回收站 ----------
  function say(msg, bad, ms) {
    if (window.__tbsToast) { window.__tbsToast(String(msg), !!bad, ms || (bad ? 8000 : 4000)); return; }
    if (window.console) console.log('[review] ' + msg);
  }

  function modal(title, build) {
    if (typeof window.openModal !== 'function') { say('弹窗组件没就绪：点 ⟳ 刷新界面再试', true, 8000); return; }
    window.openModal(title, build);
  }

  function refreshAfter(rel) {
    var br = window.__SR;
    if (br && typeof br.close === 'function' && br.cur && (br.cur === rel || String(br.cur).indexOf(String(rel) + '/') === 0)) br.close();
    load(curRel);
    try { window.dispatchEvent(new CustomEvent('sr-refresh')); } catch (e) { wbWarn(e) }
  }

  function openRowMenu(rel, r) {
    if (!K || typeof K.remove !== 'function' || typeof K.rename !== 'function') {
      say('主进程还是旧的：重启一次工作台后再管理文档', true, 8000);
      return;
    }
    modal('管理 · ' + r.name, function (body) {
      body.appendChild(el('div', 'sr-edit-hint', rel + (r.isDir ? '　·　文件夹' : '　·　文件')));
      var acts = el('div', 'sr-edit-actions');

      var rename = el('button', 'sr-edit-btn', '重命名');
      rename.type = 'button';
      rename.addEventListener('click', function () { openRename(rel, r.name); });
      acts.appendChild(rename);

      var del = el('button', 'sr-edit-btn is-danger', '删除（移入回收站）');
      del.type = 'button';
      var armed = false, armTimer = null;
      del.addEventListener('click', function () {
        if (!armed) {
          armed = true;
          del.textContent = '确认删除？再点一次';
          armTimer = setTimeout(function () {
            armed = false; del.textContent = '删除（移入回收站）';
          }, 5000);
          return;
        }
        if (armTimer) clearTimeout(armTimer);
        del.disabled = true;
        Promise.resolve(K.remove({ rel: rel })).then(function (res) {
          if (!res || !res.ok) throw new Error((res && res.err) || '主进程没回话');
          say('已移入回收站：' + r.name, false, 4000);
          if (typeof window.closeModal === 'function') window.closeModal();
          refreshAfter(rel);
        }).catch(function (e) {
          del.disabled = false;
          say('删除失败：' + ((e && e.message) || e), true, 8000);
        });
      });
      acts.appendChild(del);

      var reveal = el('button', 'sr-edit-btn', '在资源管理器显示');
      reveal.type = 'button';
      reveal.addEventListener('click', function () {
        if (!srRevealPath(srFull(rel))) say('打不开资源管理器', true, 5000);
      });
      acts.appendChild(reveal);
      body.appendChild(acts);
      body.appendChild(el('div', 'sr-edit-hint', '删除只是移入 .回收站，可在工具栏 ♻ 里恢复。'));
    });
  }

  function openRename(rel, oldName) {
    if (!K || typeof K.rename !== 'function') { say('主进程还是旧的：重启一次工作台后再改名', true, 8000); return; }
    modal('重命名', function (body) {
      body.appendChild(el('div', 'sr-edit-hint', '只改名字，不移动位置：' + rel));
      var inp = el('input', 'sr-edit-in');
      inp.type = 'text';
      inp.value = String(oldName || '');
      body.appendChild(inp);
      var msg = el('div', 'sr-edit-msg');
      var acts = el('div', 'sr-edit-actions');
      var save = el('button', 'sr-edit-btn is-primary', '保存');
      save.type = 'button';
      var cancel = el('button', 'sr-edit-btn', '取消');
      cancel.type = 'button';
      cancel.addEventListener('click', function () { if (typeof window.closeModal === 'function') window.closeModal(); });
      save.addEventListener('click', function () {
        save.disabled = true;
        msg.textContent = '';
        Promise.resolve(K.rename({ rel: rel, name: inp.value })).then(function (res) {
          if (!res || !res.ok) throw new Error((res && res.err) || '主进程没回话');
          say('已重命名：' + res.name, false, 4000);
          if (typeof window.closeModal === 'function') window.closeModal();
          var br = window.__SR;
          var wasOpen = br && (br.cur === rel || String(br.cur).indexOf(rel + '/') === 0);
          // 当前浏览目录本身或它的上级被改名：跟着新路径走，别停在已经不存在的旧目录
          if (curRel === rel) curRel = res.rel;
          else if (String(curRel).indexOf(rel + '/') === 0) curRel = res.rel + curRel.slice(rel.length);
          load(curRel);
          if (wasOpen) {
            if (!res.isDir && typeof br.open === 'function') br.open(res.rel, res.name);
            else if (typeof br.close === 'function') br.close();
          }
        }).catch(function (e) {
          save.disabled = false;
          msg.textContent = '没改成：' + ((e && e.message) || e);
        });
      });
      acts.appendChild(save); acts.appendChild(cancel);
      body.appendChild(acts); body.appendChild(msg);
    });
  }

  function openCreate() {
    if (!K || typeof K.create !== 'function') { say('主进程还是旧的：重启一次工作台后再新建', true, 8000); return; }
    modal('新建', function (body) {
      body.appendChild(el('div', 'sr-edit-hint', '建在当前目录：' + (srAbs(curRel) || '')));
      var kind = el('select', 'sr-edit-in');
      [['md', 'Markdown 文档（.md）'], ['txt', '纯文本（.txt）'], ['dir', '文件夹']].forEach(function (x) {
        var o = el('option'); o.value = x[0]; o.textContent = x[1]; kind.appendChild(o);
      });
      body.appendChild(kind);
      var name = el('input', 'sr-edit-in');
      name.type = 'text';
      name.placeholder = '名字（md/txt 不写扩展名会自动补）';
      body.appendChild(name);
      var ta = el('textarea', 'sr-edit-ta');
      ta.placeholder = '初始内容（可留空，保存后再写）';
      body.appendChild(ta);
      var msg = el('div', 'sr-edit-msg');
      var acts = el('div', 'sr-edit-actions');
      var save = el('button', 'sr-edit-btn is-primary', '新建');
      save.type = 'button';
      var cancel = el('button', 'sr-edit-btn', '取消');
      cancel.type = 'button';
      cancel.addEventListener('click', function () { if (typeof window.closeModal === 'function') window.closeModal(); });
      function syncKind() { ta.style.display = kind.value === 'dir' ? 'none' : ''; }
      kind.addEventListener('change', syncKind);
      syncKind();
      save.addEventListener('click', function () {
        save.disabled = true;
        msg.textContent = '';
        Promise.resolve(K.create({ dir: curRel, name: name.value, kind: kind.value, content: ta.value })).then(function (res) {
          if (!res || !res.ok) throw new Error((res && res.err) || '主进程没回话');
          say('已新建：' + res.name, false, 4000);
          if (typeof window.closeModal === 'function') window.closeModal();
          load(curRel);
          var br = window.__SR;
          if (!res.isDir && br && typeof br.open === 'function') br.open(res.rel, res.name, res.size, res.mtime);
        }).catch(function (e) {
          save.disabled = false;
          msg.textContent = '没建成：' + ((e && e.message) || e);
        });
      });
      acts.appendChild(save); acts.appendChild(cancel);
      body.appendChild(acts); body.appendChild(msg);
    });
  }

  function openTrash() {
    if (!K || typeof K.trash !== 'function' || typeof K.restore !== 'function' || typeof K.purge !== 'function' || typeof K.emptyTrash !== 'function') {
      say('主进程还是旧的：重启一次工作台后再看回收站', true, 8000);
      return;
    }
    modal('回收站', function (body) {
      function paint() {
        body.innerHTML = '';
        body.appendChild(el('div', 'sr-edit-hint', '回收站在 ' + srAbs('.回收站') + '；这里的「彻底删除」不可恢复。'));
        Promise.resolve(K.trash()).then(function (res) {
          if (!res || !res.ok) throw new Error((res && res.err) || '主进程没回话');
          var items = res.items || [];
          if (!items.length) { body.appendChild(el('div', 'sr-empty', '回收站是空的。')); return; }
          var head = el('div', 'sr-edit-actions');
          var empty = el('button', 'sr-edit-btn is-danger', '清空回收站');
          empty.type = 'button';
          var armed = false;
          empty.addEventListener('click', function () {
            if (!armed) { armed = true; empty.textContent = '确认清空？再点一次'; return; }
            empty.disabled = true;
            Promise.resolve(K.emptyTrash()).then(function (r) {
              if (!r || !r.ok) throw new Error((r && r.err) || '主进程没回话');
              say('已清空回收站（' + (r.count || 0) + ' 项）', false, 4000);
              paint();
            }).catch(function (e) { empty.disabled = false; say('清空失败：' + ((e && e.message) || e), true, 8000); });
          });
          head.appendChild(empty);
          body.appendChild(head);
          items.forEach(function (it) {
            var row = el('div', 'sr-trash-row');
            var main = el('div', 'sr-trash-main');
            main.appendChild(el('b', 'sr-trash-name', (it.isDir ? '📁 ' : '') + (it.name || it.rel)));
            main.appendChild(el('div', 'sr-trash-sub', it.rel + '　·　' + (it.at ? new Date(it.at).toLocaleString() : '')));
            row.appendChild(main);
            var acts = el('div', 'sr-edit-actions');
            var restore = el('button', 'sr-edit-btn', '恢复');
            restore.type = 'button';
            restore.addEventListener('click', function () {
              restore.disabled = true;
              Promise.resolve(K.restore(it.id)).then(function (r) {
                if (!r || !r.ok) throw new Error((r && r.err) || '主进程没回话');
                say('已恢复：' + (r.rel || it.rel), false, 4000);
                load(curRel); paint();
              }).catch(function (e) { restore.disabled = false; say('恢复失败：' + ((e && e.message) || e), true, 8000); });
            });
            var purge = el('button', 'sr-edit-btn is-danger', '彻底删除');
            purge.type = 'button';
            var armed2 = false;
            purge.addEventListener('click', function () {
              if (!armed2) { armed2 = true; purge.textContent = '确认彻底删除？再点一次'; return; }
              purge.disabled = true;
              Promise.resolve(K.purge(it.id)).then(function (r) {
                if (!r || !r.ok) throw new Error((r && r.err) || '主进程没回话');
                say('已彻底删除：' + (it.name || it.rel), false, 4000);
                paint();
              }).catch(function (e) { purge.disabled = false; say('彻底删除失败：' + ((e && e.message) || e), true, 8000); });
            });
            acts.appendChild(restore); acts.appendChild(purge);
            row.appendChild(acts);
            body.appendChild(row);
          });
        }).catch(function (e) {
          body.innerHTML = '';
          body.appendChild(el('div', 'sr-empty', '读不到回收站：' + ((e && e.message) || e)));
        });
      }
      paint();
    });
  }

  function load(rel) {
    if (!K) {
      list.innerHTML = '';
      list.appendChild(el('div', 'sr-empty', '主进程接口 app.review 未就绪（需要重启 GUI）'));
      return;
    }
    curRel = String(rel || '');
    paintPath();
    var my = ++seq;
    list.innerHTML = '';
    list.appendChild(el('div', 'sr-empty', '读取中…'));
    Promise.resolve(K.files(curRel)).then(function (res) {
      if (disposed || my !== seq) return;
      if (!res || !res.ok) { list.innerHTML = ''; list.appendChild(el('div', 'sr-empty', (res && res.err) || '读取失败')); return; }
      rowsCache = res.rows || [];
      picked = (window.__SR && window.__SR.cur) || picked;
      paintRows();
    }).catch(function (e) {
      if (disposed || my !== seq) return;
      list.innerHTML = '';
      list.appendChild(el('div', 'sr-empty', '读取异常：' + e.message));
    });
  }

  // 预览面板切换文档 → 高亮（必要时跟着跳目录）；它在空状态点目录 → 这里跳过去
  function onPick(ev) {
    var rel = ev && ev.detail && ev.detail.rel;
    if (!rel) return;
    picked = rel;
    var dir = rel.indexOf('/') >= 0 ? rel.replace(/[^/]*$/, '').replace(/\/$/, '') : '';
    if (dir !== curRel) load(dir); else paintRows();
  }
  function onGoto(ev) {
    var rel = ev && ev.detail && typeof ev.detail.rel === 'string' ? ev.detail.rel : '';
    load(rel);
  }
  window.addEventListener('sr-pick', onPick);
  window.addEventListener('sr-goto', onGoto);
  // ★2026-10-13★ 预览面板点了「✕ 关闭」⇒ 这里只**取消高亮**，不跟着跳目录
  //   （不能用 sr-goto：那会把文件库整个导航回根目录，用户正翻到深目录时会很烦）
  function onClearPick() { picked = ''; paintRows(); }
  window.addEventListener('sr-clear-pick', onClearPick);

  bRoot.addEventListener('click', function () { load(''); });
  bUp.addEventListener('click', function () { load(srParent(curRel)); });
  bRe.addEventListener('click', function () { load(curRel); });
  // ⧉ 与标题行上的路径文字是同一件事：复制**当前文件夹**的绝对路径（跟左上角预览面板的 ⧉ 同一套
  // srCopy：textarea + execCommand，因为这里是 file:// 页面，navigator.clipboard 不一定可用）。
  function copyAbs() {
    var abs = srAbs(curRel);
    tip(srCopy(abs) ? '✓ 已复制路径：' + abs : '复制失败，可手动选中复制：' + abs, 3200);
  }
  bCp.addEventListener('click', copyAbs);
  fpath.addEventListener('click', copyAbs);
  bNew.addEventListener('click', function () { openCreate(); });
  bTrash.addEventListener('click', function () { openTrash(); });
  bOpenDir.addEventListener('click', function () {
    if (!srOpenPath(srAbs(curRel))) say('打不开资源管理器', true, 5000);
  });
  // 文档保存 / 新建 / 改名后由预览面板广播，右侧库跟着重读当前目录（不重置用户所在层级）
  function onRefresh() { load(curRel); }
  window.addEventListener('sr-refresh', onRefresh);

  load('');
  return function () {
    disposed = true;
    window.removeEventListener('sr-pick', onPick);
    window.removeEventListener('sr-goto', onGoto);
    window.removeEventListener('sr-clear-pick', onClearPick);
    window.removeEventListener('sr-refresh', onRefresh);
  };
};

renderers['review-doc'] = function (body, meta, head) {
  var K = (window.app && window.app.review) || null;
  body.classList.add('sr-wrap', 'sr-doc');

  var curRel = '', disposed = false, seq = 0;
  var lastText = '', lastEditable = false, lastCut = false;   // 编辑用：当前正文 / 是否可编辑 / 是否被 4 MB 截断

  // 场景内桥：右上角面板单击 → 这里打开（面板渲染顺序里本面板在前，桥一定先就位）
  var br = window.__SR || (window.__SR = {});
  // ★2026-10-11★ 桥多收两个参数（size / mtime）：右栏单击时顺手把大小、时间带过来 —— 图片/视频/PDF
  //   这类媒体就不用为了"显示大小"先把整个文件读一遍（PDF 动辄几十 MB，读进内存纯属浪费）。
  var mine = function (rel, name, size, mtime) { openDoc(rel, name, size, mtime); };
  br.open = mine;
  br.cur = '';

  var fname = el('div', 'sr-doc-name', '（未选择文档）');
  var fmeta = el('div', 'sr-doc-meta', '');
  var acts = el('div', 'sr-doc-acts');
  // 2026-12-03：自动复盘状态（开/关 · 上次 · 待处理 · 失败）+ 手动跑一次（排障用）
  var autoChip = el('span', 'sr-auto', '');
  var bAuto = el('button', 'sr-btn', '↻'); bAuto.type = 'button';
  bAuto.title = '现在跑一次（排障用；平时不用点，变化会自己触发）';
  var bRe = el('button', 'sr-btn', '⟳'); bRe.type = 'button'; bRe.title = '重新读取这个文件';
  var bEdit = el('button', 'sr-btn', '✎'); bEdit.type = 'button'; bEdit.title = '编辑这个文本文件（md / txt / 代码 / json 等）';
  var bOut = el('button', 'sr-btn', '🖥'); bOut.type = 'button'; bOut.title = '用系统默认程序打开';
  var bRev = el('button', 'sr-btn', '📂'); bRev.type = 'button'; bRev.title = '在资源管理器里显示';
  var bCp = el('button', 'sr-btn', '⧉'); bCp.type = 'button'; bCp.title = '复制完整路径';
  // ★2026-10-13★ 「✕ 关闭当前预览」（用户要求：加在「复制」右边）——此前只有"换一个文件"、没有"合上"，
  //   看完想收工只能去点别的文件，面板一直占着一份正文。
  //   行为＝回到「未选择文档」空状态 ＋ **顺手忘掉"上次看的文件"**（否则下次开面板它又自己回来了）。
  var bClose = el('button', 'sr-btn sr-btn-close', '✕'); bClose.type = 'button';
  bClose.title = '关闭当前预览（回到「未选择文档」；下次开面板不会自动恢复这个文件）';
  acts.appendChild(bAuto); acts.appendChild(bRe); acts.appendChild(bEdit); acts.appendChild(bOut); acts.appendChild(bRev); acts.appendChild(bCp); acts.appendChild(bClose);
  bEdit.disabled = true;

  // 功能按键并进面板标题行（跟窗口二 .sr-head-acts 同一套做法）：标题「文档预览」→ 文件名 → 靠右的按键。
  // 2026-12-02（用户）：标题行不再放文字说明 ——「完整路径 · 大小 · 时间」那排副标题整条去掉；
  //   文件名（当前看的是哪份）是数据，保留。拿不到 head 时退回旧横条（.sr-doc-bar），单独渲染也不会瞎。
  var SUB_HINT = '单击右上的文件即可在此预览（✎ 直接编辑，🖥 用系统程序打开）';
  // 无 head 的兜底横条里才显示路径/大小/时间；标题行模式不显示（fmeta 不挂 DOM）
  function subText(t) { if (fmeta) fmeta.textContent = (t === SUB_HINT ? '' : t); }
  // 自动复盘状态条：只读主进程递来的状态；拿不到就整条藏起来（旧主进程也不报错）
  function paintAuto(s) {
    if (!s || !s.ok) { autoChip.textContent = ''; autoChip.title = ''; autoChip.style.display = 'none'; return; }
    autoChip.style.display = '';
    var at = '';
    if (s.lastAt) {
      var d = new Date(s.lastAt);
      if (!isNaN(d.getTime())) {
        var p2 = function (n) { return (n < 10 ? '0' : '') + n; };
        at = (d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes());
      } else { at = String(s.lastAt).slice(5, 16).replace('T', ' '); }
    }
    var txt = '自动复盘 ' + (s.enabled === false ? '关' : '开');
    if (s.running) txt += ' · 正在复盘…';
    else if (at) txt += ' · 上次 ' + at;
    else txt += ' · 还没跑过';
    if (s.pending) txt += ' · 待处理 ' + s.pending;
    autoChip.textContent = txt;
    autoChip.classList.toggle('is-bad', s.lastOk === false);
    autoChip.title = s.lastOk === false
      ? ('上次失败：' + (s.lastErr || '未知') + '（点 ↻ 可重跑；开关在 控制台→自动维护）')
      : '变化触发，不定时；关机期间的变化开机补。开关：控制台→自动维护；点 ↻ 可手动跑一次。';
  }
  function refreshAuto() {
    if (!K || typeof K.autoStatus !== 'function') return;
    Promise.resolve(K.autoStatus()).then(paintAuto).catch(function () { /* 旧主进程：不显示 */ });
  }
  if (head) {
    // sr-head-doc：文件名 + 状态 + 按键并进标题这一排（见 styles.css）
    head.classList.add('sr-head', 'sr-head-doc');
    acts.classList.add('sr-head-acts');
    var titleEl = head.querySelector('.panel-title');
    if (titleEl) {
      head.insertBefore(fname, titleEl.nextSibling);
      head.insertBefore(autoChip, fname.nextSibling);
      head.insertBefore(acts, autoChip.nextSibling);
    } else { head.appendChild(fname); head.appendChild(autoChip); head.appendChild(acts); }
  } else {
    var bar = el('div', 'sr-doc-bar');
    bar.appendChild(fname); bar.appendChild(autoChip); bar.appendChild(fmeta); bar.appendChild(acts);
    body.appendChild(bar);
  }

  var md = el('div', 'sr-md');
  body.appendChild(md);

  var tip = srTipIn(head, body, acts);

  // ---------- 非文本类：整块交给通用预览渲染器（复用，不重写）----------
  // ★2026-10-11★ 用户要求「预览能预览的全部文件」。图片（滚轮缩放）、视频/音频（播放条）、
  //   PDF（内核自带阅读器）、HTML（内嵌渲染）这四类**一行渲染代码都不在这儿写** ——
  //   直接把通用预览渲染器 renderers.view 挂进内容区，用它的 window.__kunViews[面板id] 把文件递过去
  //   （跟「设计杂活」预览面板、流程画布双击节点同一条路）。以后 view 那边的图片缩放 / PDF 兜底 /
  //   播放器修好了，这里跟着一起好。
  //   ⚠ 它是往 md 里塞 .view-bar / .view-body / .view-status 的**列式**布局 ⇒ 需要 styles.css 的
  //     `.sr-md.sr-media` 那条规则（收掉正文内边距/滚动，并收掉与面板标题行重复的那条 view 工具行）。
  var MEDIA_ID = 'sr-doc-media';
  var mediaCleanup = null, mediaApi = null;
  function dropMedia() {
    if (mediaCleanup) { try { mediaCleanup(); } catch (e) { wbWarn(e) } }
    mediaCleanup = null;
    mediaApi = null;
    md.classList.remove('sr-media');
    if (md.firstChild) md.innerHTML = '';
  }
  function showMedia(kind, rel, name) {
    if (!mediaApi) {
      // ★ 第一次挂通用预览渲染器之前必须先把内容区清干净：上一个文件若是**文本**，
      //   它的 <pre> 是直接写在 md 里的（不属于 view 的 bodyBox，view 的 clearBody 清不掉它），
      //   留着就会把 .view-body 挤成 0 高 —— 表现为"标题栏换成了图片名，正文还是上一篇的文字，
      //   图/PDF 其实已经加载了却看不见"（2026-10-11 探针实测抓到的真 bug）。
      if (md.firstChild) md.innerHTML = '';
      md.classList.add('sr-media');
      mediaCleanup = renderers.view(md, { id: MEDIA_ID });     // ← 复用：它自己往 md 里建「工具行/主体/状态行」
      mediaApi = (window.__kunViews || {})[MEDIA_ID] || null;
    } else {
      md.classList.add('sr-media');
    }
    if (!mediaApi) { showOpaque(rel, name); return; }          // 极端情况（注册表没拿到）⇒ 退回提示卡，绝不白屏
    mediaApi.show({ path: srFull(rel), title: name || '', kind: kind });
  }
  // 「内核渲染不了」的格式（docx/xlsx/pptx/zip/psd…）：说清是什么格式、为什么看不了，并给一个
  // **写在卡片里**的「用系统默认程序打开」按钮 —— 用户明确要求"不要白屏、不要静默失败"。
  function showOpaque(rel, name) {
    dropMedia();
    var box = el('div', 'sr-raw');
    var e = srExtOf(rel);
    box.appendChild(el('div', 'sr-raw-ic', '🧩'));
    box.appendChild(el('div', 'sr-raw-t', (name || rel.split('/').pop() || rel) + (e ? '（.' + e + '）' : '')));
    box.appendChild(el('div', 'sr-raw-s', '这种格式没法在面板里内嵌预览（Word / Excel / PPT / WPS 文档、压缩包、PSD 这类"打包格式"都算）。'
      + '用系统里默认的程序打开它就能看 —— 预览面板不会白屏，也不会默默什么都不做。'));
    var row = el('div', 'sr-raw-acts');
    var b1 = el('button', 'sr-qbtn sr-qopen', '🖥 用系统默认程序打开');
    b1.type = 'button';
    b1.addEventListener('click', function () { if (!srOpenPath(srFull(rel))) tip('打不开：主进程没有 openPath', 4000); });
    var b2 = el('button', 'sr-qbtn', '📂 在资源管理器里显示');
    b2.type = 'button';
    b2.addEventListener('click', function () { if (!srRevealPath(srFull(rel))) tip('打不开：主进程没有 revealPath', 4000); });
    row.appendChild(b1); row.appendChild(b2);
    box.appendChild(row);
    box.appendChild(el('div', 'sr-raw-path', srFull(rel)));
    md.appendChild(box);
  }
  // 打开过一次就记一次（下次 ⟳ / 切场景回来恢复），并让右栏跟着高亮 —— 两条都是原来散在成功分支里的
  function markPicked(rel) {
    try { localStorage.setItem(SR_LAST_KEY, rel); } catch (e) { wbWarn(e) }
    try { window.dispatchEvent(new CustomEvent('sr-pick', { detail: { rel: rel } })); } catch (e) { wbWarn(e) }
  }
  // 非 md 的文本（txt / json / 代码 / csv / log…）：**按原文显示**，不丢换行。
  //   （以前所有文本都被丢进 Markdown 渲染器 ⇒ json / 代码会被并成一整段，看着就像坏了）
  function showPlainText(text) {
    dropMedia();
    md.appendChild(el('pre', 'sr-pre', String(text == null ? '' : text)));
    md.scrollTop = 0;
  }
  function showMarkdown(text) {
    dropMedia();
    md.innerHTML = srMd(text);
    md.scrollTop = 0;
  }

  // 编辑当前文本文件：只改正文，不碰路径；4 MB 以上只读了前 4 MB，绝不允许保存（否则会截断原文）
  function openEditor() {
    if (!curRel) { tip('先从右上「库」里选一个文件', 4000); return; }
    if (!lastEditable) { tip('这种格式不能在面板里直接编辑', 4000); return; }
    if (lastCut) { tip('文件超过 4 MB，这里只读了前 4 MB，不能保存（会截断原文）', 8000); return; }
    if (!K || typeof K.write !== 'function') { tip('主进程还是旧的：重启一次工作台后再编辑', 8000); return; }
    if (typeof window.openModal !== 'function') { tip('弹窗组件没就绪：点 ⟳ 刷新界面再试', 8000); return; }
    window.openModal('编辑 · ' + (fname.textContent || curRel.split('/').pop()), function (body) {
      body.appendChild(el('div', 'sr-edit-hint', '正在改：' + srFull(curRel)));
      var ta = el('textarea', 'sr-edit-ta');
      ta.value = String(lastText == null ? '' : lastText);
      body.appendChild(ta);
      var msg = el('div', 'sr-edit-msg');
      var acts = el('div', 'sr-edit-actions');
      var save = el('button', 'sr-edit-btn is-primary', '保存');
      save.type = 'button';
      var cancel = el('button', 'sr-edit-btn', '取消');
      cancel.type = 'button';
      cancel.addEventListener('click', function () { if (typeof window.closeModal === 'function') window.closeModal(); });
      save.addEventListener('click', function () {
        save.disabled = true;
        msg.textContent = '';
        Promise.resolve(K.write({ rel: curRel, content: ta.value })).then(function (res) {
          if (!res || !res.ok) throw new Error((res && res.err) || '主进程没回话');
          if (typeof window.closeModal === 'function') window.closeModal();
          tip('已保存：' + (curRel.split('/').pop() || curRel), 3000);
          openDoc(curRel, null);
          try { window.dispatchEvent(new CustomEvent('sr-refresh')); } catch (e) { wbWarn(e) }
        }).catch(function (e) {
          save.disabled = false;
          msg.textContent = '没保存成：' + ((e && e.message) || e);
        });
      });
      acts.appendChild(save); acts.appendChild(cancel);
      body.appendChild(acts); body.appendChild(msg);
    });
  }

  async function openDoc(rel, name, size, mtime) {
    rel = String(rel || '');
    if (!rel) return;
    if (!K) {
      dropMedia();
      md.appendChild(el('div', 'sr-empty', '主进程接口 app.review 未就绪（需要重启 GUI）'));
      return;
    }
    curRel = rel;
    br.cur = rel;
    lastText = ''; lastEditable = false; lastCut = false;
    bEdit.disabled = true;
    syncClose();                                  // 有文件了 ⇒ ✕ 可用（2026-10-13）
    fname.textContent = name || rel.split('/').pop() || rel;
    fname.title = srFull(rel);
    var kind = srKindOf(rel);
    var title = srFull(rel) + (size ? '　·　' + srSize(size) : '') + (mtime ? '　·　' + srTime(mtime) : '');
    var my = ++seq;
    // ① 媒体类（图片/视频/音频/PDF/HTML/Office）：**不读盘**，直接交给通用预览渲染器
    //    ★2026-10-13★ office 也走这条：通用预览渲染器那边会先让主进程转成 PDF，再用内核 PDF 阅读器显示
    if (kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'pdf' || kind === 'html' || kind === 'office') {
      subText(title);
      showMedia(kind === 'html' ? 'web' : kind, rel, name);
      markPicked(rel);
      return;
    }
    // ② 打包类（zip/rar/7z/psd/exe/db/iso/apk…）：内核渲染不了、也转不出 PDF ⇒ 提示卡 + 系统打开按钮
    if (kind === 'opaque') {
      subText(title);
      showOpaque(rel, name);
      markPicked(rel);
      return;
    }
    // ③ 文本类（md / 源码 / 数据 / 配置 / 认不出扩展名的）：读 utf8 正文
    subText('读取中…');
    dropMedia();
    md.innerHTML = '<div class="sr-empty">读取中…</div>';
    let res = null;
    try { res = await K.read(rel); } catch (e) { res = { ok: false, err: '读取异常：' + ((e && e.message) || e) }; }
    if (disposed || my !== seq) return;
    if (!res || !res.ok) {
      // ★2026-10-11★ 文件不在了（ENOENT：stat/readFile 失败，多见于档案里删过/改过名）⇒ 说人话 + 忘掉这个路径 + 回根，
      //   绝不把内核的 "ENOENT: no such file or directory, stat '…'" 原文糊在面板上。其它错误（越界/目录/权限/编码）照旧原样显示。
      if (/ENOENT|no such file or directory/i.test(String((res && res.err) || ''))) {
        emptyState('上次看的文件不在了（可能已改名或移动）　·　原路径：' + srFull(rel) + '　·　已回到档案根目录');
        try { localStorage.removeItem(SR_LAST_KEY); } catch (e) { wbWarn(e) }
        try { window.dispatchEvent(new CustomEvent('sr-goto', { detail: { rel: '' } })); } catch (e) { wbWarn(e) }
        return;
      }
      dropMedia();
      md.appendChild(el('div', 'sr-empty', (res && res.err) || '读取失败'));
      subText('');
      return;
    }
    var txt = String(res.content == null ? '' : res.content);
    // 认不出扩展名的文件（无后缀 / .sample 这类）：正文里出现 NUL（或大量坏字符）= 其实是二进制
    //   ⇒ 退回"打不开"卡片，绝不把乱码糊在面板里（不静默失败）
    if (kind === 'maybe-text' && srLooksBinary(txt)) {
      subText(srFull(rel) + '　·　' + srSize(res.size) + '　·　' + srTime(res.mtime));
      showOpaque(rel, name);
      markPicked(rel);
      return;
    }
    lastText = txt;
    lastCut = !!res.cut;
    // 可编辑与否以主进程判定的文本扩展名为准：无后缀 / 二进制误判的 maybe-text 只预览，不给 ✎
    lastEditable = !!res.text;
    bEdit.disabled = !lastEditable || lastCut;
    bEdit.title = !lastEditable ? '这种格式不能在面板里直接编辑（只支持文本类）'
      : lastCut ? '文件超过 4 MB，只读了前 4 MB，不能在这里保存'
        : '编辑这个文本文件（md / txt / 代码 / json 等）';
    subText(srFull(rel) + '　·　' + srSize(res.size) + '　·　' + srTime(res.mtime));
    if (kind === 'md') showMarkdown(txt); else showPlainText(txt);
    if (res.cut) md.insertBefore(el('div', 'sr-cut', '⚠ 文件超过 4 MB，这里只渲染了前 4 MB'), md.firstChild);
    markPicked(rel);
  }

  // 文档里的链接：站内相对链接 → 原地跟读（_索引.md 里那一堆链接直接点就行）；外链 → 交给系统浏览器
  md.addEventListener('click', function (ev) {
    var a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
    if (!a) return;
    var href = a.getAttribute('href') || '';
    ev.preventDefault();
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(href)) { srOpenPath(href); return; }
    if (href.charAt(0) === '#') return;
    // ★2026-10-13★ Markdown 里的目标路径必须允许**百分号编码**：文件名带半角空格或半角括号时
    //   （例：`中国鸟类图鉴(1).pdf`、`中国毒蛇及蛇伤救治 (蓝海，陈远聪).pdf`），
    //   裸写会被 Markdown 语法截断（`)` 提前结束目标），所以档案索引里统一写成 `%28`/`%20`
    //   —— 浏览器会自动解码，但这里是自己的渲染器，不解码就点不开（表现为"链接是死的"）。
    //   实测：自我复盘 `关系复盘\_索引.md`、`我的知识库\...\_索引.md` 里共 14 条这类链接。
    if (href.indexOf('%') >= 0) { try { href = decodeURI(href); } catch (e) { wbWarn(e) } }
    var dir = curRel.indexOf('/') >= 0 ? curRel.replace(/[^/]*$/, '') : '';
    openDoc(srJoin(dir, href), null);
  });

  // 空状态：一段说明 + 根目录里的文档/目录快捷入口
  function emptyState(notice) {
    dropMedia();
    lastText = ''; lastEditable = false; lastCut = false;
    bEdit.disabled = true;
    fname.textContent = '（未选择文档）';
    subText(SUB_HINT);
    var box = el('div', 'sr-empty sr-empty-big');
    box.appendChild(el('div', 'sr-empty-t', '自我复盘 · 文件预览'));
    if (notice) box.appendChild(el('div', 'sr-empty-s', notice));   // ★2026-10-11★ 回根原因（上次看的文件不在了），说人话
    box.appendChild(el('div', 'sr-empty-s', '在右上角「库」里单击一个文件，这里就会预览它（目录单击＝进入）。'
      + '单击、双击、怎么点都只在这里预览，只有这排的 🖥 才会拉起外部程序。'
      + '能预览的：md / txt / 代码 / json / csv 这些文本、图片（可滚轮缩放）、视频、音频、PDF、HTML、'
      + 'Word / Excel / PPT（自动转成 PDF 内嵌）；压缩包这类真的看不了的，会给一张提示卡 + 一键「用系统默认程序打开」。'
      + '看完点 ✕ 就能合上。'));
    md.appendChild(box);
    syncClose();                                  // 空状态 ⇒ ✕ 置灰（2026-10-13）
    if (!K) return;
    Promise.resolve(K.files('')).then(function (res) {
      if (disposed || !res || !res.ok) return;
      var quick = el('div', 'sr-quick');
      (res.rows || []).filter(function (r) { return r.isDir; }).forEach(function (r) {
        var b = el('button', 'sr-qbtn sr-qdir', '📁 ' + r.name);
        b.type = 'button';
        b.title = '在右上面板里进入这个目录';
        b.addEventListener('click', function () {
          try { window.dispatchEvent(new CustomEvent('sr-goto', { detail: { rel: r.name } })); } catch (e) { wbWarn(e) }
        });
        quick.appendChild(b);
      });
      (res.rows || []).filter(function (r) { return !r.isDir; }).slice(0, 6).forEach(function (r) {
        var b = el('button', 'sr-qbtn', r.name);
        b.type = 'button';
        b.addEventListener('click', function () { openDoc(r.name, r.name); });
        quick.appendChild(b);
      });
      if (quick.childNodes.length) md.appendChild(quick);
    }).catch(function () { /* ignore */ });
  }

  bAuto.addEventListener('click', function () {
    if (!K || typeof K.autoRun !== 'function') { tip('主进程还是旧的：重启一次工作台', 8000); return; }
    bAuto.disabled = true;
    Promise.resolve(K.autoRun()).then(function (r) {
      bAuto.disabled = false;
      if (!r || !r.ok) { tip('没跑起来：' + ((r && r.err) || '未知原因'), 8000); return; }
      tip('已开始；写完会出现在「复盘」里', 4000);
      setTimeout(function () { if (!disposed) refreshAuto(); }, 3000);
    }).catch(function (e) {
      bAuto.disabled = false;
      tip('没跑起来：' + ((e && e.message) || e), 8000);
    });
  });
  bRe.addEventListener('click', function () { if (curRel) openDoc(curRel, null); });
  bEdit.addEventListener('click', openEditor);
  bOut.addEventListener('click', function () { if (curRel && !srOpenPath(srFull(curRel))) tip('打不开：主进程没有 openPath', 4000); });
  bRev.addEventListener('click', function () { if (curRel && !srRevealPath(srFull(curRel))) tip('打不开：主进程没有 revealPath / openFolder', 4000); });
  bCp.addEventListener('click', function () { if (curRel) tip(srCopy(srFull(curRel)) ? '✓ 已复制完整路径' : '复制失败', 2200); });

  // ---- ✕ 关闭当前预览（2026-10-13 加）----
  // 没打开任何文件时置灰（不然点了没反应，像坏了）。
  function syncClose() { bClose.disabled = !curRel; }
  function closeDoc() {
    if (!curRel) return;
    dropMedia();                                  // 图片/视频/PDF/HTML 这类挂在预览区的要一起销毁
    seq++;                                        // 还在路上的读取结果作废
    curRel = ''; br.cur = '';
    // 忘掉"上次看的文件"：不清的话下次开面板（或点 ⟳）它又自己恢复了，跟"我关掉了"矛盾
    try { localStorage.removeItem(SR_LAST_KEY); } catch (e) { wbWarn(e) }
    emptyState('已关闭预览　·　再点右上角「库」里的文件名就能重新打开');
    syncClose();
    // 右上角文件库把高亮也去掉（只清高亮，不跳目录 —— 他可能正翻在很深的目录里）
    try { window.dispatchEvent(new CustomEvent('sr-clear-pick')); } catch (e) { wbWarn(e) }
    tip('已关闭预览', 1600);
  }
  bClose.addEventListener('click', closeDoc);
  // 右栏文档管理（新建 / 改名 / 删除 / 回收站）在文档发生变化后广播 → 当前预览重读一次
  function onRefreshDoc() { if (curRel) openDoc(curRel, null); }
  window.addEventListener('sr-refresh', onRefreshDoc);
  // 右栏删除当前文件时用它先合上预览，避免留下一份已删文件的正文
  br.close = closeDoc;

  var last = '';
  try { last = localStorage.getItem(SR_LAST_KEY) || ''; } catch (e) { last = ''; }
  if (last) openDoc(last, null);
  else if (K && typeof K.latest === 'function') {
    // 2026-12-03：没记住上次看的文件时，自动打开最新一篇复盘 —— 用户不用自己去翻「复盘」目录
    Promise.resolve(K.latest()).then(function (r) {
      if (disposed) return;
      if (r && r.ok && r.rel) openDoc(r.rel, null); else emptyState();
    }).catch(function () { if (!disposed) emptyState(); });
  } else emptyState();
  refreshAuto();
  window.addEventListener('focus', refreshAuto);

  return function () {
    disposed = true;
    seq++;                     // 还在路上的读取结果一律作废
    dropMedia();               // 挂在这儿的通用预览渲染器（图/视频/PDF/HTML）要一起销毁，别留下监听与 webview
    window.removeEventListener('focus', refreshAuto);
    window.removeEventListener('sr-refresh', onRefreshDoc);
    if (window.__SR && window.__SR.open === mine) window.__SR.open = null;
    if (window.__SR && window.__SR.close === closeDoc) window.__SR.close = null;
    if (window.__SR && window.__SR.cur === curRel) window.__SR.cur = '';
  };
};

// ============ 右上角「MCP」开关面板（2026-09-21）============
// 面板本体在同目录 mcp-panel.js：本文件每次点 ⟳ 都会重新执行，所以这里用带版本号的
// 动态 <script> 把面板也一起重载（删旧的再加新的）—— 改面板只需点 ⟳，不必重启 GUI。
(function () {
  try {
    var old = document.getElementById('mcp-panel-script');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var s = document.createElement('script');
    s.id = 'mcp-panel-script';
    s.src = 'mcp-panel.js?v=' + Date.now();
    (document.body || document.documentElement).appendChild(s);
  } catch (e) { if (window.console) console.warn('[mcp] 面板加载失败', e); }
})();

// ---- 网页版 AI 桥（renderer\webai-bridge.js）----
// 让任何会话/脚本能问顶栏那 5 个免费网页版（入口：scripts\webai.mjs）。
// 靠 window.__kunWebAiBridge 幂等：⟳ 重跑只是换一次回调，监听不叠（preload 侧只有一个分发器）。
(function () {
  var old = document.getElementById('webai-bridge-script');
  if (old && old.parentNode) old.parentNode.removeChild(old);
  var s = document.createElement('script');
  s.id = 'webai-bridge-script';
  s.src = 'webai-bridge.js?v=' + Date.now();
  (document.body || document.documentElement).appendChild(s);
})();

// ============ 面板对话框「焦点自愈」（2026-09-21）============
// 症状（用户实测原话）：对准面板窗口打字，字不进对话输入框、聊天框不显示，切到别的软件再切回来才好。
// 病因：宿主（<webview> 的 embedder）与 guest 的焦点不同步 —— guest 里的 composer 本来记得焦点，
//       但系统焦点没交给 guest，键盘事件就落在宿主那层（字跑到左上角那块），对话输入框自然不动。
// 修法：只在「guest 内部没有任何可编辑元素持有焦点」时，把焦点交回 guest **最靠下**的可编辑元素
//       （DSH 的 composer 就在页面底部）。用户正在打字时它已经持有焦点 ⇒ 这条分支不会走 ⇒ 绝不打断输入。
// 三道护栏（都是实测会踩到的场景）：
//   ① 宿主自己在输入（重命名节点、画布输入框等）⇒ 不抢；
//   ② 用户正待在别的 <webview> 里（顶栏网页版 AI 窗口、另一个面板）⇒ 不抢；
//   ③ 同一个位置 300ms 内只做一次（focus / transition 会连成一串）。
// 触发点＝用户手动的那个动作：窗口重新拿到系统焦点（alt-tab 回来）／页面重新可见／面板动画结束。
// 生效：改本文件 → 点顶栏 **⟳**（renderer 热更新），**不用重启**。排查用：控制台 `__kunFocusHealNow()`。
(function () {
  // 2026-12-04：改成「可重装」——原来 `if (window.__kunFocusHeal) return` 让 ⟳ 永远沿用第一份闭包，
  //   改了护栏也热更不进去（本次 select 护栏就吃过这个亏：不重启壳，旧 heal 还在抢下拉焦点）。
  //   现在重跑先解绑上一份监听，再装新的一份，⟳ 即生效、且不会越叠越多。
  if (window.__kunFocusHealCleanup) {
    try { window.__kunFocusHealCleanup(); } catch (e) { /* 可静默：旧实例清理失败不影响新实例接管 */ }
  }
  window.__kunFocusHeal = true;
  var HEAL = '(function(){try{' +
    'function ok(el){return !!el&&(el.tagName==="TEXTAREA"||el.tagName==="INPUT"||el.isContentEditable===true);}' +
    'var a=document.activeElement;' +
    'if(ok(a)){var ra=a.getBoundingClientRect();if(ra.width>40&&ra.height>8)return "keep:"+a.tagName;}' +
    'var n=document.querySelectorAll("textarea,[contenteditable=true]"),best=null,bestTop=-1e9;' +
    'for(var i=0;i<n.length;i++){var e=n[i],r=e.getBoundingClientRect(),s=getComputedStyle(e);' +
    'if(r.width<40||r.height<8||s.display==="none"||s.visibility==="hidden"||s.pointerEvents==="none")continue;' +
    'if(r.top>bestTop){bestTop=r.top;best=e;}}' +
    'if(best){try{best.focus();}catch(e2){}return "fix:"+best.tagName;}' +
    'return "none";}catch(e){return "err";}})()';
  function panelWv() {                        // 正在显示的那个对话面板 webview（有面积 = 在显示）
    var list = document.querySelectorAll('#harness-webview, webview.harness-wv'), best = null, area = 0;
    for (var i = 0; i < list.length; i++) {
      var wv = list[i], r;
      try { r = wv.getBoundingClientRect(); } catch (e) { continue; }
      if (r.width < 120 || r.height < 120) continue;
      var s = getComputedStyle(wv);
      if (s.display === 'none' || s.visibility === 'hidden') continue;
      if (r.width * r.height > area) { area = r.width * r.height; best = wv; }
    }
    return best;
  }
  var last = 0;
  // 留痕：每次自愈都往 data\focus-heal.log 追一行（只留最后 300 行）——
  // 这样"到底有没有再犯"不用靠用户开控制台，看文件就知道（走 app.file 通道，只允许 <盘根>:/E: 盘）。
  var LOG = '<工作台>\\外壳\\data\\focus-heal.log';
  function logHeal(why, r) {
    try {
      if (!window.app || !window.app.file || !window.app.file.write) return;
      window.app.file.read(LOG).then(function (res) {
        var old = (res && res.ok && res.text) ? res.text.split('\n') : [];
        var d = new Date();
        var stamp = d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2) +
          ' ' + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2) + ':' + ('0' + d.getSeconds()).slice(-2);
        old.push(stamp + '  ' + why + ' → ' + r);
        var keep = old.filter(function (x) { return x !== ''; }).slice(-300);
        return window.app.file.write(LOG, keep.join('\n') + '\n');
      }).catch(function () { });
    } catch (e) { wbWarn(e) }
  }
  function heal(why) {
    var wv = panelWv();
    // 2026-12-03：未 attach / 未 dom-ready 的 webview 只有壳元素，没有 executeJavaScript
    //   （实测报 `wv.executeJavaScript is not a function` 和 `The WebView must be attached to the DOM…`）。
    //   这时候自愈也做不了，直接跳过等下一轮，别每 60ms 刷一条 warn。
    if (!wv || typeof wv.focus !== 'function' || typeof wv.executeJavaScript !== 'function') return;
    var ae = document.activeElement;                                   // ①② 两道护栏
    if (ae && ae !== document.body) {
      if (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable) return;
      // 2026-12-04：下拉（含自绘菜单）正在用 ⇒ 不抢。原来只挡输入框，select 一拿到焦点就被 heal 送回 guest，
      //   自绘菜单跟着 focusout 收掉，用户看到的就是「下拉点开闪一下就没了」。
      if (ae.tagName === 'SELECT') return;
      if (ae.tagName === 'WEBVIEW' && ae !== wv) return;
    }
    try { wv.focus(); } catch (e) { wbWarn(e) }
    try {
      wv.executeJavaScript(HEAL).then(function (r) {
        logHeal(why, r);
        if (window.console && r && r.indexOf('fix') === 0) console.log('[focus-heal] ' + why + ' → ' + r);
      }).catch(function () { });
    } catch (e) { wbWarn(e) }
  }
  function healSoon(why) {
    var t = Date.now(); if (t - last < 300) return; last = t;           // ③ 防抖
    setTimeout(function () { heal(why); }, 60);
  }
  function onWinFocus() { healSoon('win-focus'); }
  function onVisible() { if (!document.hidden) healSoon('visible'); }
  function onTrans(e) {
    var c = e.target && e.target.classList;
    if (c && (c.contains('panel-body') || c.contains('view-body') || c.contains('webai-body'))) healSoon('anim');
  }
  window.addEventListener('focus', onWinFocus);
  document.addEventListener('visibilitychange', onVisible);
  document.addEventListener('transitionend', onTrans, true);
  window.__kunFocusHealNow = function () { heal('manual'); return 'ok'; };   // 手动触发（排查用）
  window.__kunFocusHealCleanup = function () {
    window.removeEventListener('focus', onWinFocus);
    document.removeEventListener('visibilitychange', onVisible);
    document.removeEventListener('transitionend', onTrans, true);
    if (window.__kunFocusHealNow) window.__kunFocusHealNow = null;
    window.__kunFocusHealCleanup = null;
  };
})();

// ================= 独立窗口「置顶」（2026-09-23 第十一轮；第十二轮修"刷新多一个" + 换线性图钉）=================
// 场景分离窗口（?solo=1，主进程 createWindow({scene}) 打开的独立窗口）顶部菜单栏加一个置顶按钮：
// 点它 = 主进程 win.setAlwaysOnTop 开关 ⇒ 置顶后窗口浮在最上层，缩小独立窗口也能
// 「一边看独立窗口、一边看主窗口」，点主窗口/其它页面不会被遮挡。再点取消。
// 放 renderers.js（⟳ 即见）；切置顶走 app.setAlwaysOnTop（preload/main 暴露，重启 GUI 后可用；
// 老宿主没有它 ⇒ 按钮不显示，不崩）。
// ⚠ **必须幂等**：⟳ 是**热更新**（renderer.js 的 hotReloadRenderers() 重新加载本文件、DOM 不重载）
//   ⇒ 这段 IIFE 每点一次 ⟳ 就重跑一遍。原来无条件 insertBefore，点几次就插几个按钮（用户实测报的 bug）。
//   现在：先摘掉旧的 #btn-flow-pin 再重建 —— 旧的 click 监听随节点一起丢掉，**不会**出现"两个监听
//   各切一次 = 点了没反应"；置顶状态记在 data-on 上（DOM 不重载 ⇒ 刷新后状态不丢，接着显示"已置顶"）。
// 图标：与顶栏其它线性图标（手机/技能）同款 —— 16×16、currentColor、stroke-width 1.3 的**图钉**，
//   不再是 📌 emoji（emoji 大小/配色跟着系统字体走，跟顶栏不搭）。
(function () {
  if (!/[?&]solo=1/.test(window.location.search || '')) return;   // 只在独立窗口显示
  var bar = document.querySelector('.titlebar-controls');
  var minBtn = document.getElementById('btn-min');
  if (!bar || !minBtn) return;
  if (!(window.app && window.app.setAlwaysOnTop)) return;         // 老宿主没有这个 IPC ⇒ 干脆不显示按钮

  var PIN_SVG = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">'
    + '<path d="M6.15 1.85h3.7" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>'
    + '<path d="M7.05 1.85v3.3L4.85 7.6v1.25h6.3V7.6L8.95 5.15v-3.3" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>'
    + '<path d="M8 8.85v5.3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>'
    + '</svg>';

  var prevs = document.querySelectorAll('#btn-flow-pin');        // ⚠ 老版本可能已经插了**好几个**（同 id 重复），getElementById 只拿得到第一个 ⇒ 用 querySelectorAll 全摘
  var on = prevs.length ? prevs[prevs.length - 1].getAttribute('data-on') === '1' : false;
  prevs.forEach(function (b) { b.remove(); });                   // 连旧的 click 监听一起丢掉（避免双触发）
  var btn = el('button', 'tb-btn tb-tools');
  btn.type = 'button';
  btn.id = 'btn-flow-pin';
  btn.innerHTML = PIN_SVG;
  function paint() {
    btn.classList.toggle('on', on);
    btn.setAttribute('data-on', on ? '1' : '0');
    btn.title = on
      ? '已置顶（点我取消：窗口回到普通层，会被其它窗口挡住）'
      : '置顶显示：窗口浮在最上层，缩小后一边看独立窗口一边看主窗口';
  }
  btn.addEventListener('click', async function () {
    var want = !on;
    on = want; paint();                     // 先乐观切换（IPC 回来前界面不卡）
    try {
      var r = await window.app.setAlwaysOnTop(want);
      if (!r || !r.ok) { on = !want; paint(); }
    } catch (e) { on = !want; paint(); }
  });
  paint();
  bar.insertBefore(btn, minBtn);            // 排在 ─ □ ✕ 那组前面，紧挨窗口控制按钮
})();

// ==========================================================================================
// 2026-10-19（宿主：「看着没变化」）—— 样式表热重载
//   根因：刷新面板只重载 webview + 重跑页面脚本，**不会重新拉样式表** ⇒ 改 CSS 以前必须整页刷新。
//   做法：定时 stat 每份样式表的 mtime，任一变了就**全部**换查询串 ⇒ 浏览器重新拉文件。
//   2026-11-27：样式拆成 21 份（styles.css + styles-<组>.css），只盯 styles.css 会让分区里的改动不生效。
//   纯渲染层（不碰 main/preload）；幂等：计时器挂在 window.__dshCssHot 上，⟳ 多次也只跑一个。
// ==========================================================================================
(function cssHotReload() {
  try {
    if (window.__dshCssHot) return;
    var F = window.app && window.app.file;
    if (!F || !F.stat) return;                       // 老宿主没有 stat ⇒ 静默跳过
    var links = [].slice.call(document.querySelectorAll('link[rel="stylesheet"][href*="styles"]'))
      .filter(function (l) { return /styles(-[\w-]+)?\.css/.test(l.getAttribute('href') || ''); });
    if (!links.length) return;
    var winPath = decodeURIComponent(location.pathname).replace(/^\//, '').replace(/\//g, '\\');
    var dir = winPath.replace(/[^\\]+$/, '');
    var files = links.map(function (l) {
      var h = (l.getAttribute('href') || '').split('?')[0].replace(/^\.\//, '');
      return { link: l, name: h, path: dir + h.replace(/\//g, '\\'), last: 0 };
    });
    window.__dshCssHot = { at: Date.now(), files: files, n: 0 };
    function tick() {
      Promise.all(files.map(function (f) {
        return Promise.resolve().then(function () { return F.stat(f.path); }).catch(function () { return null; });
      })).then(function (sts) {
        var changed = false;
        sts.forEach(function (st, i) {
          if (!st || !st.exists) return;
          var t = Number(st.mtime) || 0;
          if (!t) return;
          if (files[i].last && t !== files[i].last) changed = true;   // 首轮只记基线
          files[i].last = t;
        });
        if (!changed) return;
        var stamp = Date.now();
        files.forEach(function (f) { f.link.href = f.name + '?v=' + stamp; });
        window.__dshCssHot.n++;
        window.__dshCssHot.at = Date.now();
        if (window.console) console.log('[cssHot] 样式分区变了 ⇒ 全部重新加载（第 ' + window.__dshCssHot.n + ' 次）');
      }).catch(function () { /* 读不到就算了 */ });
    }
    tick();
    setInterval(tick, 3000);      // 21 份一起 stat，间隔从 2s 放到 3s
  } catch (e) { wbWarn(e) }
})();

// ==========================================================================================
// 2026-10-19 22:4x（宿主：「打开工作台时 B站场景的网页也露出来」· dg-dsh 定位）
//   机制：切视图只切 .active 类 ⇒ #scenario-view 变 display:none，但 Electron 的 <webview> 是独立 guest view，
//         **不跟着 display:none 隐藏** ⇒ 残影露出来（harness 视图里也能看到 B站网页）。
//   做法：用本仓既有先例（renderers.js L1412：隐藏层用 opacity:0 + pointer-events:none，**不用 display:none**，
//         否则终端/webview 的尺寸测量会失真）——
//     · #scenario-view 失去 .active ⇒ 把里面所有 webview 设 opacity:0 / pointer-events:none（保留尺寸与运行状态）
//     · 重新拿到 .active ⇒ 还原
//     · ⛔ 绝不动 src / 不 reload（B站登录态与页面进度都要保住）
//     · ⚠ 只管 #scenario-view 里的 webview，**不碰 harness 自己的 #harness-webview**
//   场景 A⇄B 互切：grid 会被重建、旧 guest 可能残留一帧 ⇒ 点场景标签时先 park，400ms 后按 .active 状态复位。
// ==========================================================================================
(function parkScenarioWebviews() {
  try {
    if (window.__dshParkWv) return;                       // 幂等：⟳ 多次只装一次
    var host = document.getElementById('scenario-view');
    if (!host) return;
    window.__dshParkWv = true;

    function each(fn) {
      var list = host.querySelectorAll('webview');
      for (var i = 0; i < list.length; i++) fn(list[i]);
    }
    function parkOne(w, hide) {
      if (hide) {
        if (!w.__dshParked) {
          w.__dshParked = { opacity: w.style.opacity, pe: w.style.pointerEvents };
        }
        w.style.opacity = '0';
        // 2026-11-20 卡顿治理：透明度 0 的 guest 照样全速跑（fix/铺满/钉会话三套循环），
        //   切走的缓存场景还会各留一份 ⇒ 通知 guest 把循环停掉；切回来再唤醒。
        if (w.__kunRunState !== false) {
          w.__kunRunState = false;
          try { w.executeJavaScript('window.__kunSetActive && window.__kunSetActive(false)').catch(function () { }); } catch (e) { wbWarn(e) }
        }
        // 2026-10-19 宿主「B站内容操作不了」：这里原来越权设了 pointer-events:none，
        //   一旦某次 sync 没跑（页面重建时序）就会把可见的 webview 钉成不可点。
        //   其实隐藏时父级不可见，本来就点不到 ⇒ 这行不需要。
      } else if (w.__dshParked) {
        w.style.opacity = w.__dshParked.opacity || '';
        w.style.pointerEvents = '';   // 无条件清掉：宁可多点穿透，也不能让页面点不动
        delete w.__dshParked;
        if (w.__kunRunState !== true) {
          w.__kunRunState = true;
          try { w.executeJavaScript('if(window.__kunSetActive)window.__kunSetActive(true); if(window.__pinTick)window.__pinTick();').catch(function () { }); } catch (e) { wbWarn(e) }
        }
      }
    }
    // 2026-11-18 场景暂存：一个场景一个 .scene-stage，切走的 stage 只是叠在底下（opacity:0）。
    //   Electron 的 <webview> 是独立 guest view，父级透明它照样画 ⇒ 非活动 stage 里的 webview 必须单独停掉。
    function stageHidden(w) {
      try {
        var st = w.closest ? w.closest('.scene-stage') : null;
        return !!(st && !st.classList.contains('active'));
      } catch (e) { return false; }
    }
    function hiddenOf(w) {
      return !host.classList.contains('active') || stageHidden(w);
    }
    function sync() { each(function (w) { parkOne(w, hiddenOf(w)); }); }
    window.__dshParkSync = sync;   // renderer.js 切 stage 时同步调用（不必等 MutationObserver 的下一拍）

    // ① 视图切换：盯 #scenario-view 的 class
    new MutationObserver(sync).observe(host, { attributes: true, attributeFilter: ['class'] });
    sync();

    // ② 场景 A⇄B：点标签时先压住，等重建完（400ms）再按当前可见性复位
    // 2026-10-19 宿主「B站内容操作不了」：原来点场景标签会先 park(true) 再 400ms 复位 ⇒ 时序一乱就把页面钉成不可点。
    //   这里整段撤掉：A⇄B 的残帧最多闪一下，但绝不会让人点不动（可点优先于好看）。
    // ③ 兜底：舞台增删 / 某个 stage 的 .active 变化时，让里面的 webview 跟随当前可见性
    var stages = document.getElementById('scene-stages');
    if (stages) {
      new MutationObserver(sync).observe(stages, {
        attributes: true, attributeFilter: ['class'], subtree: true, childList: true
      });
    }
    // 2026-10-19 兜底看门狗：每 2s 校正一次 —— 场景视图激活、stage 也激活时，被 park 过的 webview 立即还原。
    //   （宁可多跑一个很轻的定时器，也不允许"页面看得见却点不动"）
    setInterval(sync, 2000);
    // 2026-10-19 23:2x（bv-ai：也许输入没路由到 guest）—— 场景激活时给 webview 补一次 focus（无损）。
    //   ⚠ `重新 append` 那条我先**不启用**：移动 <webview> 可能让 guest 重载（B站会丢页面进度），
    //   等探针 `_点击探针.json` 里的 clicks / hostTop 出来再决定（clicks=0 且 hostTop=webview 才用）。
    new MutationObserver(function () {
      try {
        if (!host.classList.contains('active')) return;
        var ws = host.querySelectorAll('webview');
        for (var i = 0; i < ws.length; i++) {
          var w = ws[i];
          if (hiddenOf(w)) continue;   // 藏在非活动 stage 里的不算"可见"
          // 2026-10-19 23:3x：探针实测 clicks=0 且 hostTop=webview（没有遮挡、自身也没 pointer-events）
          //   ⇒ 就是 guest 的输入没路由。按 bv-ai 建议：**可见后重新挂一次**（同父容器内 append 回去），
          //   强制 guest 重新计算输入区域。每个 webview 只做一次（避免每次切场景都重挂）。
          if (w && !w.__dshRemounted) {
            w.__dshRemounted = 1;
            try { var pp = w.parentNode; if (pp) pp.appendChild(w); } catch (e) { wbWarn(e) }
          }
          try { if (w && w.focus) w.focus(); } catch (e) { wbWarn(e) }
        }
      } catch (e) { wbWarn(e) }
    }).observe(host, { attributes: true, attributeFilter: ['class'] });
    if (window.console) console.log('[park] 场景 webview 停车机制已装（opacity 方案，不动 src）');
  } catch (e) { wbWarn(e) }
})();

// ==========================================================================================
// 2026-10-21（宿主：顶栏 ⟳ 刷不到「原始对话面板」，而且它有时会空白）
//   ⟳ 原来只做两件事：热更新渲染器 + 重建**本地场景**；Harness（场景 0，内嵌 webview）根本不碰
//   ⇒ 所以刷不到。这里补一层（放 renderers.js，可热重载、不用重启工作台）：
//     ① Harness 页签下点 ⟳ ⇒ 真 reload 那个 webview（会话/布局都在引擎侧，刷新不丢）
//     ② 刷完 2.5s 自检：还空白 ⇒ 重新取一次带 token 的地址强刷
//     ③ 自愈：guest 进程崩了 / did-fail-load ⇒ 自动重载（最多 3 次，间隔递增，60s 冷却）
//     ④ 窗口获得焦点时，若当前就在 Harness 页且是空白 ⇒ 自动恢复（同样带冷却）
// ==========================================================================================
(function harnessRefreshHook() {
  var wv = document.getElementById('harness-webview');
  var btn = document.getElementById('btn-refresh');
  var view = document.getElementById('harness-view');
  if (!wv || !btn || !view) return;

  // 2026-10-21（宿主改口径）：**把"刷新"拆开** —— 顶栏 ⟳ 只刷场景，不再碰对话；
  //   对话面板单独一颗按钮，放在场景栏右侧「余额」旁边（宿主原话："到余额旁边专门刷新对话的"）。
  //   ⚠ 这一段必须放在"是否已挂监听"的判断**之前**：hotReload 重跑本文件时它每次都要重新插一次按钮。
  window.__mountChatReload = function () {
    try {
      var right = document.querySelector('.scenebar-right');
      if (!right) return;
      var olds = document.querySelectorAll('#btn-chat-reload');
      for (var i = 0; i < olds.length; i++) { if (olds[i].parentNode) olds[i].parentNode.removeChild(olds[i]); }
      var b = document.createElement('button');
      b.type = 'button';
      b.id = 'btn-chat-reload';
      b.className = 'sb-reload';
      b.innerHTML = '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">'
        + '<path d="M13.25 8a5.25 5.25 0 1 1-1.62-3.79" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/>'
        + '<path d="M13.45 2.35v3.5H9.95" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>'
        + '</svg><span>刷新对话</span>';
      b.title = '只重载 DSH 引擎 的对话面板（场景不变、会话不丢；面板空白时点它就能救回来）';
      b.addEventListener('click', function (ev) { ev.stopPropagation(); reloadHarness(); });
      var chip = document.getElementById('balance-chip');
      if (chip && chip.parentNode === right) right.insertBefore(b, chip);   // 紧挨「余额」左边
      else right.insertBefore(b, right.firstChild);
    } catch (e) { wbWarn(e) }
  };
  window.__mountChatReload();

  if (window.__harnessRefreshHooked) {        // ⟳ 重注入：别挂第二份监听
    window.__harnessWv = wv;
    return;
  }
  window.__harnessRefreshHooked = true;
  window.__harnessWv = wv;

  var BLANK_PROBE = '(() => { try {'
    + ' var r = document.getElementById("root"); if (!r || r.children.length === 0) return false;'
    + ' if (document.querySelector(\'[data-side="sidebar"]\') || document.querySelector("[data-chat-flow]") || document.querySelector("[data-phase]")) return true;'
    + ' return (r.innerText || "").trim().length > 20;'
    + ' } catch (e) { return false; } })()';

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
      t.style.setProperty('--tbs-stay', '3600ms');   // 底部寿命条按这个时长走，与下面的 3600 同步
      box.appendChild(t);
      setTimeout(function () { t.classList.add('out'); setTimeout(function () { t.remove(); }, 320); }, 3600);
    } catch (e) { wbWarn(e) }
  }
  function isActive() { try { return view.classList.contains('active'); } catch (e) { return false; } }
  var lastAuto = 0;
  function canAuto() { var now = Date.now(); if (now - lastAuto < 60000) return false; lastAuto = now; return true; }

  function reloadHarness(why, quiet) {
    try {
      var src = wv.getAttribute('src') || '';
      if (!src) {
        // 还没拿到地址（引擎刚起）⇒ 交给 renderer.js 的 loadHarness
        if (typeof window.loadHarness === 'function') window.loadHarness();
        if (!quiet) toast('对话面板还没加载，已让它重新加载');
        return;
      }
      try { wv.reload(); } catch (e) { wbWarn(e) }
      if (!quiet) toast('已刷新对话界面' + (why ? '（' + why + '）' : ''));
      setTimeout(verify, 2500);
    } catch (e) { if (!quiet) toast('刷新失败：' + ((e && e.message) || e), true); }
  }

  // 刷完自检：还是空白 ⇒ 重新取一次带 token 的地址，强刷一遍
  function verify() {
    var p;
    try { p = wv.executeJavaScript(BLANK_PROBE); } catch (e) { return; }
    if (!p || !p.then) return;
    p.then(function (ok) {
      if (ok) return;
      try {
        if (!(window.app && window.app.getHarnessUrl)) return;
        window.app.getHarnessUrl().then(function (url) {
          if (!url) return;
          try { wv.setAttribute('src', 'about:blank'); } catch (e) { wbWarn(e) }
          setTimeout(function () { try { wv.setAttribute('src', url); } catch (e) { wbWarn(e) } }, 80);
          toast('界面仍是空白 ⇒ 已重新取地址强刷（多半是引擎 token 换过了）', true);
        }).catch(function () { /* ignore */ });
      } catch (e) { wbWarn(e) }
    }).catch(function () { /* 执行不了 = 还在加载 */ });
  }

  // 自愈 ①：guest 进程崩了
  var autoTries = 0;
  try {
    wv.addEventListener('render-process-gone', function () {
      if (autoTries >= 3) return;
      autoTries++;
      setTimeout(function () { reloadHarness('渲染进程崩了，自动恢复', true); }, 800 * autoTries);
    });
    wv.addEventListener('crashed', function () {
      if (autoTries >= 3) return;
      autoTries++;
      setTimeout(function () { reloadHarness('渲染进程崩了，自动恢复', true); }, 800 * autoTries);
    });
    // 自愈 ②：加载失败（-3 = 主动取消，不算）
    wv.addEventListener('did-fail-load', function (e) {
      if (e && e.errorCode === -3) return;
      if (autoTries >= 3) return;
      autoTries++;
      setTimeout(function () { reloadHarness('加载失败，自动恢复', true); }, 1200 * autoTries);
    });
    wv.addEventListener('did-finish-load', function () { autoTries = 0; });
  } catch (e) { wbWarn(e) }

  // 自愈 ③：窗口回到前台、且当前就在 Harness 页 → 探一次空白（60s 冷却）
  window.addEventListener('focus', function () {
    if (!isActive()) return;
    if (!canAuto()) return;
    var p;
    try { p = wv.executeJavaScript(BLANK_PROBE); } catch (e) { return; }
    if (!p || !p.then) return;
    p.then(function (ok) {
      try { if (!ok && !wv.isLoading()) reloadHarness('检测到空白，自动恢复', true); } catch (e) { wbWarn(e) }
    }).catch(function () { /* ignore */ });
  });
})();

// ==========================================================================================
// 2026-10-21（宿主：「把这四个用一个大胶囊扩住，他们是一类」）
//   这四个 = 插件 🧩 / 技能 ✨ / MCP 🔌 / 工具 🛠 —— 都是"扩展类"入口，
//   原来散在顶栏里跟 ⟳、序号、模型、窗口按钮混在一起。这里给它们套一个圆角大胶囊（.tb-group）。
//   ⚠ btn-mcp 是 mcp-panel.js **后来才插**的 ⇒ 用 MutationObserver + 前 12 秒补几次，
//      保证它一出现就被收进同一个胶囊；⟳ 重注入也幂等（有 #tb-group-ext 就只校正顺序）。
// ==========================================================================================
(function extGroupTopbar() {
  var IDS = ['btn-plugins', 'btn-skills', 'btn-mcp', 'btn-tools'];
  function ensure() {
    try {
      var controls = document.querySelector('#titlebar .titlebar-controls');
      var first = document.getElementById('btn-plugins');
      if (!controls || !first) return;
      var group = document.getElementById('tb-group-ext');
      if (!group) {
        group = document.createElement('div');
        group.className = 'tb-group';
        group.id = 'tb-group-ext';
        group.title = '扩展：插件 / 技能 / MCP / 工具';
        controls.insertBefore(group, first);
      }
      var want = [];
      for (var i = 0; i < IDS.length; i++) {
        var b = document.getElementById(IDS[i]);
        if (b) want.push(b);
      }
      var now = Array.prototype.slice.call(group.children);
      var same = want.length === now.length && want.every(function (b, k) { return now[k] === b; });
      if (!same) { for (var j = 0; j < want.length; j++) group.appendChild(want[j]); }
    } catch (e) { wbWarn(e) }
  }
  ensure();
  var tries = 0;
  var t = setInterval(function () { ensure(); if (++tries > 20) clearInterval(t); }, 600);
  try {
    var c = document.querySelector('#titlebar .titlebar-controls');
    if (c && window.MutationObserver) {
      var mo = new MutationObserver(function () { ensure(); });
      mo.observe(c, { childList: true });
    }
  } catch (e) { wbWarn(e) }
  window.addEventListener('focus', ensure);
})();

// 2026-10-22（宿主：分离窗口拖不动、要"左上角标题能拖"）——
//   .brand 从 no-drag 改成 drag（整块标题都能拖窗口），代价是 :hover 不投递事件 ⇒ 版本卡出不来。
//   补法：只有那颗小圆点还留 no-drag（能收鼠标事件），悬停它时给 .brand 挂 .is-tip，CSS 负责显示版本卡。
//   放 renderers.js ⇒ ⟳ 即生效，不用重启。
(function brandTipOnDot() {
  try {
    var brand = document.querySelector('#titlebar .brand');
    var dot = document.getElementById('brand-dot');
    if (!brand || !dot || dot.__tipBound) return;
    dot.__tipBound = true;
    dot.addEventListener('mouseenter', function () { brand.classList.add('is-tip'); });
    dot.addEventListener('mouseleave', function () { brand.classList.remove('is-tip'); });
  } catch (e) { wbWarn(e) }
})();

// 2026-10-22（宿主：预览统一收到「设置 → 启动动画」插件页）——
//   外壳只负责"被叫醒"：插件写 外壳\data\boot-preview.json  {"id":"<动画id>","at":<毫秒>}
//   这里每 1.2 秒看一眼；at 比上次处理过的更大就 __bootPreview(id) 播一遍。
//   · at 记在 localStorage（app.bpw.at）⇒ 页面重载/重启不会把同一条指令再播一次
//   · 每次热注入重挂 interval（先 clear），避免旧实例被页面重载带走后变哑巴
//   · 只读文件，不写不删
(function bootPreviewWatch() {
  try {
    var F = window.app && window.app.file;
    if (!F || !F.read) return;
    if (window.__bpwTimer) { clearInterval(window.__bpwTimer); window.__bpwTimer = null; }
    var CFG = ((window.app && window.app.paths && window.app.paths.dataDir) || '.') + '\\boot-preview.json';
    var KEY = 'app.bpw.at';
    var lastAt = 0;
    try { lastAt = Number(localStorage.getItem(KEY)) || 0; } catch (e) { wbWarn(e) }
    window.__bpwTimer = setInterval(function () {
      if (document.hidden) return;
      Promise.resolve(F.read(CFG)).then(function (r) {
        var txt = (typeof r === 'string') ? r : ((r && (r.text || r.content)) || '');
        if (!txt) return;
        var j = null;
        try { j = JSON.parse(txt); } catch (e) { return; }
        var at = Number(j && j.at) || 0;
        if (!at || at <= lastAt) return;
        lastAt = at;
        try { localStorage.setItem(KEY, String(at)); } catch (e) { wbWarn(e) }
        var id = j && j.id ? String(j.id) : '';
        if (window.__bootPreview) window.__bootPreview(id || undefined);
      }).catch(function () { /* 读不到安静跳过 */ });
    }, 1200);
  } catch (e) { wbWarn(e) }
})();
