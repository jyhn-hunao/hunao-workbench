// 渲染分区 · view（从 renderers.js 拆出 · 2026-11-27 · M2）
//
// 本组面板：view
// 为什么按领域一个文件：renderers.js 已 2.9 万行，改一个面板就是一整文件 diff；
//   同领域的面板一起改、一起 review、一起回滚，比一个类型一个碎文件好找。
//
// ⚠ 本文件**不声明** var renderers = {}（那是 renderers.js 的活），只往上面挂 type；
// ⚠ 顶层声明一律 function，不用 const/let —— ⟳ 会带时间戳重复加载本文件，重复声明会直接报错；
// ⚠ 加载顺序：renderers.js 在前（建对象 + 共享 helper），本文件在后（挂 type）。
//
// ============ view：通用预览 / 编辑面板（视频工作流 窗口1 用）============
// 干什么：把"当前这一步要看的东西"摊在一个面板里 —— 文本(md/txt，**能直接改、能存盘**) / 图片 / 视频 / 音频 / 网页。
// 谁驱动它：别的面板把文件递过来（流程画布双击「文案」节点 ⇒ V.show({path})）。
//   面板都在**同一个文档**里 ⇒ 靠 window.__kunViews[面板id] 这个小注册表互相调函数，
//   **不需要新 IPC**（跨进程的 AI 面板才必须走文件）。
// 为什么把窗口1 从"内嵌 ComfyUI"改成它（用户 2026-09-20 定的）：窗口1 当**通用预览位** ——
//   以后每个节点（文案 / 动画 / 成片）双击都往这里摊，不用为每种东西各开一个面板。
//   ComfyUI 控制台没丢：配在 quickLinks 里，右上角一个按钮就能切过去看。
//
// 场景 json 可配（全选填）：
//   meta.quickLinks  [{ label, url, launchPath }]  右上角常驻入口；带 launchPath 的多一个「🖥 桌面启动」
//   meta.hint        空状态里的自定义说明
// 读文件靠宿主能力 app.file（2026-09-20 新加的 IPC）：没有它 = 主进程还是旧的（没重启过 GUI），
//   这时**图片/视频/网页照样能看**（让内核自己按 file:// 读），只有"文本内容"和"保存"要等重启一次。
// ★2026-10-13★ 收第三个参数 head（面板标题行）：用户要求「功能按键压到标题栏、跟标题共用一排，省内容空间」——
//   拿得到 head ⇒ 文件名 + 那排按键并进标题行，内容区第一行就是正文；
//   拿不到（内部复用调用，例如自我复盘 review-doc 把 view 挂进自己内容区）⇒ 退回原来的体内工具行，单独渲染也不会瞎。
/* global VIEW_LANG, el, flowPathParts, makePanel, renderers, wbWarn, wireHeadNoDrag */

// ============ CodeMirror 按需加载（2026-12-01 · 性能体检 P0-1）============
// 为什么：首屏同步加载 core 392 KB + 21 个语言模式 316 KB = 718 KB / 22 个文件，
//   占首屏同步字节的 19.6%；而首屏场景（人格 3 块面板）根本不开编辑器 —— 纯浪费。
// 什么时候加载：首次打开文本预览/编辑时（本文件 openText 里是唯一调用点），之后全程复用。
// 顺序铁律：core → 基础模式（xml / css / javascript / clike）→ 依赖它们的（htmlmixed / php）。
//   与 2026-11-27 版 index.html 的静态加载顺序逐行一致，只是搬到这里执行。
// 降级：任何一步失败都 resolve(false)，调用方退回纯 textarea（原来就有的 else 分支），不抛给面板。
// P1-1：rust / dockerfile 两个模式依赖 addon/mode/simple.js（仓库里没有这个 addon），
//   静态加载时就在首屏抛 TypeError；这里不再加载它们 —— 它们本来也没注册成功，
//   去掉后行为一致（该语言无高亮），且首屏不再刷两条错误。要恢复就先补 addon。
// ⚠ 不声明顶层 const/let：本文件会被 ⟳ 带时间戳重复加载。状态挂在 window 上，重复加载也不会重复注入。
function ensureCodeMirror() {
  if (window.CodeMirror) return Promise.resolve(true);
  if (window.__cmLoadPromise) return window.__cmLoadPromise;
  // 1. 样式：必须插在第一份 stylesheet **之前** —— 「加载顺序 = 覆盖关系」，
  //    .CodeMirror 的主题覆盖在最后一份 styles-dialogs.css 里，插到后面会把主题盖掉。
  try {
    if (!document.querySelector('link[data-cm-css="1"]')) {
      const css = document.createElement('link');
      css.rel = 'stylesheet';
      css.href = 'vendor/codemirror/lib/codemirror.css';
      css.setAttribute('data-cm-css', '1');
      const firstSheet = document.querySelector('head link[rel="stylesheet"]');
      if (firstSheet && firstSheet.parentNode) firstSheet.parentNode.insertBefore(css, firstSheet);
      else document.head.appendChild(css);
    }
  } catch (e) { wbWarn(e, 'cm-css'); }
  // 2. 脚本：串行注入，数组顺序就是依赖顺序（别重排）
  const files = [
    'vendor/codemirror/lib/codemirror.js',
    'vendor/codemirror/mode/xml/xml.js',
    'vendor/codemirror/mode/css/css.js',
    'vendor/codemirror/mode/javascript/javascript.js',
    'vendor/codemirror/mode/clike/clike.js',
    'vendor/codemirror/mode/htmlmixed/htmlmixed.js',
    'vendor/codemirror/mode/php/php.js',
    'vendor/codemirror/mode/python/python.js',
    'vendor/codemirror/mode/sql/sql.js',
    'vendor/codemirror/mode/shell/shell.js',
    'vendor/codemirror/mode/powershell/powershell.js',
    'vendor/codemirror/mode/yaml/yaml.js',
    'vendor/codemirror/mode/properties/properties.js',
    'vendor/codemirror/mode/toml/toml.js',
    'vendor/codemirror/mode/lua/lua.js',
    'vendor/codemirror/mode/r/r.js',
    'vendor/codemirror/mode/go/go.js',
    'vendor/codemirror/mode/markdown/markdown.js',
    'vendor/codemirror/mode/ruby/ruby.js'
  ];
  function oneScript(src) {
    return new Promise(function (resolve, reject) {
      const s = document.createElement('script');
      s.src = src;
      s.async = false;          // 串行靠 Promise 链保证，这个属性只是别让浏览器自己去并行抢
      s.onload = function () { resolve(true); };
      s.onerror = function () { reject(new Error('CodeMirror 资源加载失败: ' + src)); };
      document.head.appendChild(s);
    });
  }
  window.__cmLoadPromise = files.reduce(function (p, src) {
    return p.then(function () { return oneScript(src); });
  }, Promise.resolve()).then(function () {
    return !!window.CodeMirror;
  }).catch(function (e) {
    wbWarn(e, 'cm-load');
    window.__cmLoadPromise = null;   // 失败不缓存：磁盘临时抖动不该让编辑器永久降级
    return false;
  });
  return window.__cmLoadPromise;
}

renderers.view = (body, meta, head) => {
  body.classList.add('view-panel');
  const pid = String(meta.id || 'panel');
  const A = window.app && window.app.app;      // 宿主通用能力：开外链 / 定位路径
  const F = window.app && window.app.file;     // 文件读写（没有 = 需要重启一次 GUI）
  const HOME = '预览';
  const storeKey = 'app.view.' + pid;          // 记住上次看的是哪个文件（⟳ / 切场景回来还在）
  const quickLinks = (Array.isArray(meta.quickLinks) ? meta.quickLinks : [])
    .filter(q => q && typeof q === 'object' && (q.url || q.path || q.launchPath));
  let cur = { kind: 'empty', path: '', url: '', title: '', dirty: false, size: 0, mtime: 0 };
  let inner = null;        // 当前主体元素（textarea / img / video / webview / 卡片）
  let textWrap = null;     // 文本容器（隐藏 textarea + CodeMirror）
  let taEl = null;         // CodeMirror.fromTextArea 的原始 textarea（隐藏，仅作兼容锚点）
  let cm = null;           // CodeMirror 实例（文本真源；加载失败时退回纯 textarea）
  let disposed = false;
  let readSeq = 0;         // 异步读盘令牌：切得快时，晚回来的那次结果直接丢掉
  let officeStone = 0;     // Office→PDF 转换令牌：转换是异步的（几秒），切走之后晚回来的结果不许抢屏
  let cmRaf = 0;           // CodeMirror 尺寸重算合并到一帧（见 refreshCM）

  let flash = { text: '', cls: '', until: 0 };
  let flashTimer = null;
  // 文件内查找（Ctrl+F）：匹配结果只作用于当前编辑器，不碰磁盘、不碰全局搜索。
  const find = {
    open: false, query: '', caseSensitive: false, matches: [], index: -1, truncated: false,
    dirty: false, timer: 0, bar: null, input: null, countEl: null, prev: null, next: null,
    caseBtn: null, closeBtn: null, marks: [], curMark: null
  };

  const EXT = {
    text: ['md', 'markdown', 'txt', 'json', 'jsonc', 'js', 'mjs', 'cjs', 'ts', 'css', 'py', 'bat', 'cmd', 'ps1', 'vbs',
      'ini', 'cfg', 'conf', 'log', 'csv', 'srt', 'ass', 'vtt', 'yaml', 'yml', 'xml', 'sql', 'toml', 'sh', 'env', 'gitignore'],
    image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico', 'avif'],
    video: ['mp4', 'webm', 'mov', 'mkv', 'm4v', 'avi'],
    audio: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg'],
    // 2026-09-26 加：PDF / Office（「设计杂活」场景要"什么都能预览"）
    pdf: ['pdf'],
    office: ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'rtf', 'odt', 'ods', 'odp', 'wps', 'et', 'dps']
  };
  const extOf = (p) => {
    const m = /\.([A-Za-z0-9]+)$/.exec(String(p || '').trim());
    return m ? m[1].toLowerCase() : '';
  };
  const isHtml = (p) => /^(html?|htm)$/.test(extOf(p));
  // ★2026-10-13★ 用户要求「预览能预览更多类型、别双击就拉系统程序」：把"内核怎么都看不了"的封装 / 二进制类
  //   单列一类（清单跟自我复盘的 SR_EXT_OPAQUE 一致）⇒ 给一张说清楚的卡片 + 卡片里就能系统打开，
  //   而不是把它们当文本读出一屏乱码。认不出扩展名的，靠 openText 里的二进制嗅探兜底。
  const EXT_OPAQUE = ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'psd', 'ai', 'exe', 'dll', 'msi',
    'db', 'sqlite', 'bin', 'iso', 'apk', 'ttf', 'otf', 'woff', 'woff2'];
  function pickKind(p) {
    const e = extOf(p);
    if (isHtml(p)) return 'web';                          // html：先看渲染效果，按钮能切去改源码
    if (EXT.image.indexOf(e) >= 0) return 'image';
    if (EXT.video.indexOf(e) >= 0) return 'video';
    if (EXT.audio.indexOf(e) >= 0) return 'audio';
    if (EXT.pdf.indexOf(e) >= 0) return 'pdf';                 // PDF：交给内核自带的阅读器（webview）
    if (EXT.office.indexOf(e) >= 0) return 'office';           // Office/WPS：内核渲染不了 ⇒ 给一张"怎么打开"的卡片
    if (EXT_OPAQUE.indexOf(e) >= 0) return 'opaque';           // 压缩包/安装包/二进制 ⇒ 提示卡 + 系统打开（★2026-10-13）
    return 'text';                                        // 其余都按文本读；真二进制由 openText 的嗅探退回提示卡
  }
  function fileUrl(p) { return 'file:///' + encodeURI(String(p).replace(/\\/g, '/')).replace(/^\/+/, ''); }
  const fmtSize = (n) => (!n ? '0 B' : (n < 1024 ? n + ' B' : (n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB')));
  const fmtClock = (sec) => {
    if (!sec) return '';
    try {
      const d = new Date(sec * 1000);
      const p2 = (x) => (x < 10 ? '0' + x : '' + x);
      return (d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes());
    } catch (e) { return ''; }
  };
  // noRemember：临时产物（git diff 的 .txt、转换出的 PDF）不写进"上次看的是谁"——
  //   否则下次开面板会去恢复一个 %TEMP% 文件（临时目录一清就找不到，还让人以为在预览真文件）。
  function remember(p) { try { if (cur && cur.noRemember) return; if (p) localStorage.setItem(storeKey, p); else localStorage.removeItem(storeKey); } catch (e) { wbWarn(e) } }

  // ---- DOM：一条工具行 + 主体 + 一条状态行 ----
  const HEADMODE = !!head;                 // 有标题行 ⇒ 按键并进标题行（见本渲染器顶部说明）
  const bar = el('div', 'view-bar');
  const what = el('div', 'view-what');
  const iconEl = el('span', 'view-icon', '👁');
  const nameEl = el('span', 'view-name', HOME);
  what.appendChild(iconEl); what.appendChild(nameEl);
  const acts = el('div', 'view-acts');
  bar.appendChild(what); bar.appendChild(acts);
  const bodyBox = el('div', 'view-body');
  const statusEl = el('div', 'view-status', '');
  // 2026-10-18（vw-ai 派单 · 可选）：状态行里那串路径也做成「单击即复制」，照自我复盘 fpath 的先例。
  statusEl.style.cursor = 'copy';
  statusEl.title = '点一下复制当前文件路径';
  statusEl.addEventListener('click', () => {
    const txt = String(cur.path || '').trim();
    if (!txt) return;
    const ok = () => say('✓ 已复制：' + txt);
    try { if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(txt).then(ok, () => { if (viewCopyText(txt)) ok(); }); return; } } catch (e) { wbWarn(e) }
    if (viewCopyText(txt)) ok();
  });
  if (HEADMODE) {
    head.classList.add('view-head');
    body.classList.add('view-head-mode');            // 空状态行由 CSS :empty 收掉（不白占一行）
    acts.classList.add('view-head-acts');
    nameEl.classList.add('view-head-name');
    // 插在**标题之后**：标题 → 当前文件名 → 按键（2026-12-02 起标题行不再有 .panel-sub 副标题）
    const titleEl = head.querySelector('.panel-title');
    if (titleEl) { head.insertBefore(nameEl, titleEl.nextSibling); head.insertBefore(acts, nameEl.nextSibling); }
    else { head.appendChild(nameEl); head.appendChild(acts); }
    // 标题行同时是拖拽把手 ⇒ 塞进去的东西必须阻断指针事件，否则点了没反应（公共工具，素材管理面板同一条）
    if (window.APP_RENDER_UTILS && window.APP_RENDER_UTILS.wireHeadNoDrag) {
      window.APP_RENDER_UTILS.wireHeadNoDrag(acts);
      window.APP_RENDER_UTILS.wireHeadNoDrag(nameEl);
    }
    // 2026-10-18（宿主实测反馈）：▲ 原来被 makePanel 插在 title 之后、又被这里的 nameEl/acts 挤到**✕ 关闭右边** ⇒
    //   容易误点关闭。现在把 ▲ / ◀ 都挪到**整排按钮最左边**（=「⟳ 重读」左边），并补一次 wireHeadNoDrag。
    const expBtn = head.querySelector('.panel-expand:not(.panel-expand-x)');
    if (expBtn) {
      head.insertBefore(expBtn, acts);
      if (window.APP_RENDER_UTILS && window.APP_RENDER_UTILS.wireHeadNoDrag) window.APP_RENDER_UTILS.wireHeadNoDrag(expBtn);
    }
    const expBtnX = head.querySelector('.panel-expand-x');
    if (expBtnX) {
      head.insertBefore(expBtnX, acts);
      if (window.APP_RENDER_UTILS && window.APP_RENDER_UTILS.wireHeadNoDrag) window.APP_RENDER_UTILS.wireHeadNoDrag(expBtnX);
    }
    body.appendChild(bodyBox); body.appendChild(statusEl);
  } else {
    body.appendChild(bar); body.appendChild(bodyBox); body.appendChild(statusEl);
  }

  const B = {};
  function mkBtn(key, label, title, cls) {
    const b = el('button', 'file-refresh' + (cls ? ' ' + cls : ''), label);
    b.type = 'button';
    if (title) b.title = title;
    B[key] = b;
    acts.appendChild(b);
    return b;
  }
  mkBtn('save', '💾 保存', '存盘（Ctrl+S）—— 只写 D: / E: 盘', 'primary');
  mkBtn('mode', '🎨 彩色', '按语法着色显示（只读视图）；要改代码点「✎ 编辑」', 'view-mode-btn');
  mkBtn('find', '🔍 查找', '在当前文件内查找关键字（Ctrl+F）');
  mkBtn('src', '✎ 编辑源码', '把 HTML 切回源码模式改');
  mkBtn('preview', '👁 看效果', '切回渲染效果（有改动会先存盘）');
  mkBtn('reread', '⟳ 重读', '从磁盘重新读一遍（丢掉没保存的手改）');
  mkBtn('sysopen', '🖥 系统打开', '用系统的默认程序打开这个文件');
  mkBtn('reveal', '📂 定位', '在资源管理器里选中它');
  // 2026-10-18（vw-ai 派单 · 宿主点名）：「宿主要能复制文件的具体路径」⇒ 专门一颗按钮。
  mkBtn('copypath', '⧉ 复制路径', '把这个文件的完整路径复制到剪贴板');
  mkBtn('close', '✕ 关闭', '回到空预览（文件不动）');
  // 常驻快捷入口（场景 json 配的）：视频工作流用它留住 ComfyUI 控制台
  quickLinks.forEach((q, i) => {
    const b = mkBtn('ql' + i, String(q.label || q.url || q.path), '切到这个页面：' + (q.url || q.path || q.launchPath));
    b.classList.add('view-quick');
    b.addEventListener('click', () => {
      if (q.url) open({ url: q.url, title: q.label || '' });
      else if (q.path) open({ path: q.path, title: q.label || q.kind || '' });
    });
    if (q.launchPath) {
      const d = mkBtn('qll' + i, '🖥', '桌面启动：' + q.launchPath);
      d.classList.add('view-quick');
      d.addEventListener('click', () => {
        if (A && A.openPath) A.openPath(q.launchPath);
        else say('没有宿主能力，打不开启动器', 'warn');
      });
    }
  });

  // 挂在 bodyBox 上的临时监听（换文件/⟳ 时统一摘掉，别攒着）——图片的滚轮缩放/拖动就挂这儿
  let bodyHooks = [];
  function clearBody() {
    officeStone++;                 // 任何一次"换内容"都让在飞的 Office 转换作废（否则它回来会抢屏）
    if (cmRaf) { cancelAnimationFrame(cmRaf); cmRaf = 0; }
    resetFindState();              // 换文件时查找条 / 匹配全部作废
    bodyHooks.forEach(h => { try { h(); } catch (e) { wbWarn(e) } });
    bodyHooks = [];
    if (inner && inner.parentNode) inner.parentNode.removeChild(inner);
    inner = null;
    // CodeMirror 的 DOM 和隐藏 textarea 都在 textWrap 里，整块摘掉即可
    if (textWrap && textWrap.parentNode) textWrap.parentNode.removeChild(textWrap);
    textWrap = null; taEl = null; cm = null;
  }
  function say(text, cls, ms) {
    flash = { text: text, cls: cls || '', until: Date.now() + (ms || 3500) };
    if (flashTimer) clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { if (!disposed) paintStatus(); }, (ms || 3500) + 30);
    paintStatus();
  }
  function paintStatus() {
    if (flash.until > Date.now() && flash.text) { statusEl.textContent = flash.text; statusEl.className = 'view-status ' + flash.cls; return; }
    statusEl.className = 'view-status';
    if (cur.kind === 'empty') { statusEl.textContent = F ? '' : '当前是旧主进程：文本读写要重启一次 GUI 才有（图片/视频/网页不受影响）'; return; }
    // 只读文档（画布双击「固定流程预设」摊出来的东西）：没有磁盘路径，状态行就印那句"这是什么、为什么不能改"
    if (cur.doc) { statusEl.textContent = cur.note || '只读预览'; return; }
    if (cur.url && !cur.path) { statusEl.textContent = cur.url; return; }
    if (cur.kind === 'dir') { statusEl.textContent = '文件夹 · ' + cur.path; return; }
    if (cur.kind === 'diff') { statusEl.textContent = cur.path + (cur.size ? '  ·  ' + fmtSize(cur.size) : '') + '  ·  只读 diff'; return; }
    if (cur.kind === 'diff2') { statusEl.textContent = cur.path + '  ·  左右两栏 · 只读'; return; }
    if (cur.kind === 'merge') { statusEl.textContent = cur.path + (cur.dirty ? '  ·  ● 有改动没保存' : '  ·  冲突合并编辑器'); return; }
    if (cur.kind === 'opaque') { statusEl.textContent = cur.path; return; }   // 二进制/封装类：只印路径，别写"已保存"（★2026-10-13）
    const bits = [cur.path];
    if (cur.size) bits.push(fmtSize(cur.size));
    if (cur.mtime) bits.push('改于 ' + fmtClock(cur.mtime));
    if (cur.kind === 'text') {
      const colored = !!(cur.lang && VIEW_LANG.modeOf(cur.lang));
      bits.push((colored ? '语法着色 · ' : '') + (cur.mode === 'hl' ? '只读' : '可编辑'));
    }
    bits.push(cur.dirty ? '● 有改动没保存' : '已保存');
    statusEl.textContent = bits.join('  ·  ');
  }
  function paint() {
    const label = cur.title || (cur.path ? flowPathParts(cur.path).file : (cur.url || HOME));
    // 并进标题行时，空状态的「预览」跟面板标题重复 ⇒ 留空（标题行写的就是「预览」）
    nameEl.textContent = (HEADMODE && label === HOME) ? '' : label;
    nameEl.title = cur.path || cur.url || cur.note || '';
    // 图标按 kind 查表（层层三元早在加 diff2 / merge 时就数不清括号了）
    const KIND_ICON = {
      dir: '📁', image: '🖼', video: '🎞', audio: '🔊', web: '🌐', preset: '📋', text: '✎',
      diff: '±', diff2: '⇋', merge: '⇄', office: '📘', opaque: '📦'
    };
    iconEl.textContent = KIND_ICON[cur.kind] || '👁';
    const isText = cur.kind === 'text' && !!cur.path;
    const webish = cur.kind === 'web';
    const isDir = cur.kind === 'dir';
    const htmlFile = isHtml(cur.path || '');
    // ★2026-09-26★ 按钮要**贴合场景**（用户点名）：目录视图自带「⟳ 刷新 / 📂 用资源管理器打开」，
    //   顶上那排通用的「重读 / 系统打开 / 定位」就是重复且语义不对 ⇒ 目录视图只留「✕ 关闭」。
    const on = {
      save: isText && (cur.mode !== 'hl' || !!cur.dirty),   // 只读态默认没得存；带着未保存改动时露出来，别让人只能切回编辑才能存
      mode: isText,
      find: isText && !!taEl,
      src: webish && htmlFile,
      preview: isText && htmlFile,
      reread: !!(cur.path && cur.kind !== 'empty') && !isDir,
      sysopen: !!(cur.path || cur.url) && !isDir,
      reveal: !!cur.path && !isDir,
      copypath: !!(cur.path || cur.url) && !isDir,   // 2026-10-18：漏登记会导致永远 display:none（宿主实测「按钮没出现」）
      close: cur.kind !== 'empty'
    };
    Object.keys(B).forEach(k => { if (k.indexOf('ql') !== 0) B[k].style.display = on[k] ? '' : 'none'; });
    B.save.classList.toggle('dirty', !!cur.dirty);
    if (B.find) B.find.classList.toggle('is-active', find.open);
    if (isText) {
      const hlNow = cur.mode === 'hl';
      B.mode.textContent = hlNow ? '✎ 编辑' : '🔒 只读';
      B.mode.title = hlNow ? '切换到可编辑（改动在 💾 保存后落盘）' : '切换到只读（防误改；代码仍带语法着色）';
    }
    bodyBox.dataset.mode = cur.kind;
    paintStatus();
  }
  function shell(cls) { clearBody(); const d = el('div', cls || 'view-empty'); bodyBox.appendChild(d); inner = d; return d; }
  function card(icon, title, sub, pathText) {
    const d = shell();
    d.appendChild(el('div', 'view-empty-icon', icon));
    d.appendChild(el('div', 'view-empty-title', title));
    if (sub) d.appendChild(el('div', 'view-empty-sub', sub));
    if (pathText) d.appendChild(el('div', 'view-empty-path', pathText));
    return d;
  }
  // 2026-10-20（宿主：「本场景的文件预览默认显示最近打开的文件夹以及常用的文件夹」）
  //   配了 meta.home / meta.homeFolders 才出现；点一下 ⇒ 让 meta.filesPanel 指定的「文件管理」跳过去
  //   （file 面板对外挂了 window.__kunFiles[面板id].open(路径)，同文档直调，不用新 IPC）。
  function buildHome(host) {
    host.classList.add('has-home');     // 让空状态容器放宽（.view-empty 默认按内容收缩，网格会被挤成一列）
    const wrap = el('div', 'view-home');
    host.appendChild(wrap);
    const mkSection = (title) => {
      const box = el('div', 'view-home-sec');
      box.appendChild(el('div', 'view-home-h', title));
      const grid = el('div', 'view-home-grid');
      box.appendChild(grid); wrap.appendChild(box);
      return grid;
    };
    const nameOf = (p) => {
      const t = String(p || '').replace(/[\\/]+$/, '');
      const seg = t.split(/[\\/]/).filter(Boolean).pop();
      return seg || t || String(p || '');
    };
    const chip = (label, p) => {
      const b = el('button', 'view-home-chip');
      b.type = 'button';
      b.appendChild(el('span', 'ico', '📁'));
      const mid = el('span', 'mid');
      mid.appendChild(el('span', 'n', String(label || nameOf(p))));
      mid.appendChild(el('span', 'p', String(p)));
      b.appendChild(mid);
      b.title = p + '\n点击 ⇒ 让「文件管理」跳到这个文件夹';
      b.addEventListener('click', () => {
        const api = (window.__kunFiles || {})[String(meta.filesPanel || '')];
        if (api && api.open) { api.open(p); say('文件管理 → ' + p, 'ok'); }
        else if (A && A.openPath) A.openPath(p);
        else say('这个场景没有可跳转的文件管理面板', 'warn');
      });
      return b;
    };
    const favs = (Array.isArray(meta.homeFolders) ? meta.homeFolders : [])
      .map((x) => (x && typeof x === 'object')
        ? { label: x.label || '', path: String(x.path || x.launchPath || '') }
        : { label: '', path: String(x || '') })
      .filter((x) => !!x.path);
    if (favs.length) {
      const g1 = mkSection('常用文件夹');
      favs.forEach((x) => g1.appendChild(chip(x.label, x.path)));
    }
    const TB2 = window.app && window.app.topbar;
    if (TB2 && TB2.recentFolders) {
      Promise.resolve().then(() => TB2.recentFolders()).then((r) => {
        if (disposed) return;
        const rows = ((r && r.rows) || []).filter((x) => x && x.path);
        if (!rows.length) return;
        const g2 = mkSection('最近打开的文件夹');
        rows.slice(0, 6).forEach((x) => g2.appendChild(chip('', x.path)));
      }).catch(() => { /* 读不到最近记录就不显示这一节 */ });
    }
  }
  // 空状态：说明 + 手填路径打开（没有"选择文件"对话框这回事，直接让用户粘真实路径 —— 他就喜欢写路径）
  function showEmpty(msg) {
    cur = { kind: 'empty', path: '', url: '', title: '', dirty: false, size: 0, mtime: 0 };
    remember('');
    const d = card('👁', meta.hint ? String(meta.hint) : '这里是预览位',
      msg || (meta.emptyMsg != null ? String(meta.emptyMsg)
        : '流程画布上双击一个节点，它对应的文件就摊在这里（文本能直接改、能存盘）。也可以自己填个路径：'));
    if (meta.home || meta.homeFolders) buildHome(d);
    const row = el('div', 'view-open');
    const inp = el('input', 'view-open-input');
    inp.type = 'text';
    inp.placeholder = '<视频工作流>';
    inp.spellcheck = false;
    const go = el('button', 'file-refresh', '打开');
    go.type = 'button';
    const run = () => { const p = inp.value.trim().replace(/^"|"$/g, ''); if (p) open({ path: p }); };
    go.addEventListener('click', run);
    inp.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Enter') { ev.preventDefault(); run(); }
    });
    row.appendChild(inp); row.appendChild(go);
    d.appendChild(row);
    if (quickLinks.length) d.appendChild(el('div', 'view-empty-sub', '右上角的按钮是本场景的常驻入口，点一下就在这儿打开。'));
    paint();
  }
  function needRestart(p) {
    const d = card('🔒', '这个要重启一次 GUI 才能用', F ? '' : '宿主这次启动时还没有文件读写接口（app.file）。重启 GUI 后：文本能直接在这里改、Ctrl+S 存盘。图片/视频/网页不受影响。', p);
    const row = el('div', 'view-open');
    const mk = (label, fn) => { const b = el('button', 'file-refresh', label); b.type = 'button'; b.addEventListener('click', fn); row.appendChild(b); };
    mk('🖥 用系统程序打开', () => { if (A && A.openPath) A.openPath(p); });
    mk('📂 定位', () => { if (A && A.revealPath) A.revealPath(p); });
    d.appendChild(row);
  }

  // ★2026-10-13★ 「预览更多类型」：内核渲染不了、也转不出 PDF 的封装/二进制类（zip/rar/7z/psd/exe/msi/db/iso/apk…）
  //   单独归一类 ⇒ 给一张**说清楚**的卡片 + 卡片里就能「🖥 系统打开 / 📂 定位」，绝不白屏、不静默失败（照自我复盘那份做法）。
  //   ⚠ 它同时是"素材管理双击不再拉系统程序"的兜底：用户双击一个 zip，看到的是这张卡，不是一屏乱码。
  function openOpaque(p, why) {
    const d = card('📦', '这类文件内核看不了：' + flowPathParts(p).file,
      (why ? why + '。' : '') + '它属于压缩包 / 安装包 / 二进制这类格式（内核渲染不了，也转不出 PDF）。'
      + '看内容请用系统程序打开；要在这里看，请选文本、图片、视频、音频、PDF、Office 或 HTML。', p);
    const row = el('div', 'view-open');
    const mk = (label, fn) => { const b = el('button', 'file-refresh', label); b.type = 'button'; b.addEventListener('click', fn); row.appendChild(b); };
    mk('🖥 用系统程序打开', () => { if (A && A.openPath) A.openPath(p); else say('没有宿主能力，打不开', 'warn'); });
    mk('📂 定位', () => { if (A && A.revealPath) A.revealPath(p); });
    d.appendChild(row);
    remember(p);
  }

  function editorText() { return cm ? cm.getValue() : (taEl ? taEl.value : ''); }
  function editorSelect(a, b) {
    if (cm) {
      const from = cm.posFromIndex(Math.max(0, a));
      const to = cm.posFromIndex(Math.max(0, b));
      try { cm.focus(); } catch (e) { wbWarn(e) }
      cm.setSelection(from, to);
      cm.scrollIntoView({ from: from, to: to }, 80);
      return;
    }
    if (taEl) { try { taEl.focus(); taEl.setSelectionRange(a, b); } catch (e) { wbWarn(e) } }
  }
  // 保存成功 ⇒ 广播一次（2026-12-01）：Git 面板收到立刻重读变更列表，
  //   不然要等它 20 秒一次的全量读（2 秒那拍只比对 .git 指纹，改工作区文件它看不见）。
  function notifySaved(p) {
    try { window.dispatchEvent(new CustomEvent('wb:file-saved', { detail: { path: String(p || '') } })); } catch (e) { wbWarn(e) }
  }
  async function flushDirty() {
    if (!(cur.dirty && cur.kind === 'text' && cur.path && taEl)) return;
    if (!F || !F.write) { cur.dirty = false; return; }
    const p = cur.path, text = editorText();
    let r = null;
    try { r = await F.write(p, text); } catch (e) { r = { ok: false, err: String((e && e.message) || e) }; }
    cur.dirty = false;
    if (r && r.ok) { cur.size = r.size || cur.size; cur.mtime = r.mtime || cur.mtime; say('✓ 切走之前先自动存了：' + flowPathParts(p).file, 'ok'); notifySaved(p); }
    else say('⚠ 自动保存失败：' + ((r && r.err) || '未知'), 'bad');
  }
  async function saveText() {
    if (!(cur.kind === 'text' && cur.path && taEl)) return false;
    if (!F || !F.write) { say('宿主还没重启过：重启一次 GUI 才能写文件', 'warn'); return false; }
    const r = await F.write(cur.path, editorText());
    if (r && r.ok) {
      cur.dirty = false; cur.size = r.size || 0; cur.mtime = r.mtime || 0;
      say('✓ 已保存 ' + fmtClock(r.mtime) + '  ·  ' + cur.path, 'ok');
      notifySaved(cur.path);
    } else say('⚠ ' + ((r && r.err) || '保存失败'), 'bad');
    paint();
    return !!(r && r.ok);
  }

  // 搜索面板双击命中行 → 预览打开后跳到对应行（2026-11-24）。
  // CodeMirror 里选中对应行（带 query 就选中命中词）；纯 textarea 退回原选中逻辑。
  function jumpToLine(line, query) {
    const ln = Math.max(1, Math.floor(Number(line) || 0));
    if (!taEl || !ln) return;
    const text = editorText();
    const lines = text.split('\n');
    const clamped = Math.min(ln, Math.max(1, lines.length));
    const q = String(query || '');
    let start = 0;
    for (let i = 0; i < clamped - 1; i++) start += lines[i].length + 1;
    const lineText = lines[clamped - 1] || '';
    let at = -1;
    try { at = q ? lineText.toLowerCase().indexOf(q.toLowerCase()) : -1; } catch (e) { at = -1; }
    const a = start + (at >= 0 ? at : 0);
    const b = start + (at >= 0 ? Math.min(lineText.length, at + q.length) : lineText.length);
    editorSelect(a, b);
    say('已定位到第 ' + clamped + ' 行' + (at >= 0 ? '（命中处已选中）' : ''), '', 5000);
  }

  // ---- CodeMirror 尺寸重算（2026-11-27）----
  // 为什么需要它：CM5 只在 **window.resize** 时自己重算（vendor 里 onResize → setSize），
  //   面板被展开 / 左右拉宽 / 从隐藏变显示，它都量不到 ⇒ 行号槽宽与正文对不上（行号压到代码上）、
  //   视口按旧高度只渲染几行（看着像空白）。refresh() 顺带重算行号槽宽（maybeUpdateLineNumberWidth）。
  // 只在容器真有宽高时刷：面板还在 display:none 时刷，只会把 0×0 再存成新缓存。
  function refreshCM() {
    if (!cm || disposed) return;
    const once = function () {
      if (!cm || disposed) return;
      const w = textWrap ? textWrap.clientWidth : 0;
      const h = textWrap ? textWrap.clientHeight : 0;
      if (w <= 0 || h <= 0) return;
      try { cm.refresh(); } catch (e) { wbWarn(e) }
    };
    once();
    if (cmRaf) cancelAnimationFrame(cmRaf);
    cmRaf = requestAnimationFrame(function () { cmRaf = 0; once(); });
  }
  function watchCMResize() {
    if (!textWrap || !window.ResizeObserver) return;
    try {
      const ro = new ResizeObserver(function () { refreshCM(); });
      ro.observe(textWrap);
      bodyHooks.push(function () { try { ro.disconnect(); } catch (e) { wbWarn(e) } });
    } catch (e) { wbWarn(e) }
  }

  async function openText(p, opt) {
    const o = opt || {};
    const stone = ++readSeq;
    card('⏳', '正在读：' + flowPathParts(p).file, '', p);
    if (!F || !F.read) { needRestart(p); return; }
    let r = null;
    try { r = await F.read(p); } catch (e) { r = { ok: false, err: String((e && e.message) || e) }; }
    if (disposed || stone !== readSeq) return;
    if (!r || !r.ok) {
      const d = card('⚠', '打不开这个文件', (r && r.err) || '未知错误', p);
      const row = el('div', 'view-open');
      const mk = el('button', 'file-refresh', '📄 新建空文件');
      mk.type = 'button';
      mk.addEventListener('click', async () => {
        const w = await F.write(p, '');
        if (w && w.ok) { notifySaved(p); openText(p); } else say('新建失败：' + ((w && w.err) || ''), 'bad');
      });
      const mk2 = el('button', 'file-refresh', '🖥 系统打开');
      mk2.type = 'button';
      mk2.addEventListener('click', () => { if (A && A.openPath) A.openPath(p); });
      row.appendChild(mk); row.appendChild(mk2);
      d.appendChild(row);
      remember('');
      return;
    }
    cur.size = r.size || 0; cur.mtime = r.mtime || 0; cur.dirty = false;
    // ★2026-10-13★ 认不出扩展名、其实是二进制的文件（无后缀 / .sample 这类）：读回来出现 NUL 或大量坏字符
    //   （U+FFFD = utf8 解不开的字节）⇒ 退回"看不了"卡片，绝不把乱码糊在面板里（照自我复盘那份做法）。
    const rawTxt = r.text == null ? '' : String(r.text);
    if (rawTxt && (rawTxt.indexOf('\u0000') >= 0 || (rawTxt.match(/\uFFFD/g) || []).length > 8)) {
      cur.kind = 'opaque'; paint();
      return openOpaque(p, '这个文件其实是二进制');
    }
    clearBody();
    cur.lang = VIEW_LANG.langOf(p);
    const cmMode = VIEW_LANG.modeOf(cur.lang);
    const wrap = el('div', 'view-text');
    const ta = el('textarea', 'view-ta');
    ta.value = r.text == null ? '' : String(r.text);
    ta.spellcheck = false;
    wrap.appendChild(ta);
    buildFindBar(wrap);
    // ★2026-11-27★ 顺序铁律：**先挂进文档、再建 CodeMirror**。
    //   反着来（先 fromTextArea 再 append）时，CM 在游离 DOM 上量到的是 0×0：
    //     · 视口算出 0 行 ⇒ 面板看着一片空白；
    //     · 行号槽宽算成 1px ⇒ 行号数字溢出槽、直接压在代码上。
    //   挂载之后 CM 不会自己重测，只有面板里点一下（触发内部重算）或窗口缩放才偶然恢复 ——
    //   用户看到的就是「要鼠标在面板内单击才显示出内容 + 代码和行号重叠」（2026-11-27 宿主实测）。
    bodyBox.appendChild(wrap);
    textWrap = wrap; taEl = ta;
    inner = ta;
    // CodeMirror 改成按需加载（2026-12-01）：首次打开文本预览才注入那 718 KB。
    // 等资源期间用户可能已经把面板切走 —— 回来后先验令牌，别把 CM 建到已回收的面板上
    // （那样出来的实例永远量不到尺寸，还会挂着一个没人释放的 change 监听）。
    if (await ensureCodeMirror()) {
      if (disposed || stone !== readSeq) return;
      const cfg = {
        mode: cmMode || null,
        lineNumbers: !!cmMode,           // 代码文件给行号；纯文本不带（与旧版一致）
        lineWrapping: !cmMode,           // 纯文本 / md 折行，代码不折行
        readOnly: false,
        indentUnit: 2,
        tabSize: 2,
        undoDepth: 200,
        viewportMargin: 60,
        extraKeys: {
          Tab: function (m) { m.replaceSelection('  '); },
          'Ctrl-S': function () { saveText(); }
        }
      };
      try {
        cm = window.CodeMirror.fromTextArea(ta, cfg);
        cm.on('change', onEditorChange);
        refreshCM();          // 挂载后立刻按真实宽高量一次（行号槽宽 / 视口行数都靠它）
        watchCMResize();      // 面板展开、分格变化、从隐藏变显示 ⇒ 都走它
      } catch (e) {
        wbWarn(e, 'view-cm');
        cm = null;
        ta.addEventListener('input', onEditorChange);
      }
    } else {
      ta.addEventListener('input', onEditorChange);
    }
    remember(p);
    // 代码文件默认只读着色，纯文本默认可编辑（与旧版一致）
    applyTextMode(cmMode && !o.edit ? 'hl' : 'edit');
    if (o.line) {
      const jump = { line: Math.max(1, parseInt(o.line, 10) || 1), query: String(o.query || '') };
      setTimeout(function () {
        if (disposed || stone !== readSeq) return;
        jumpToLine(jump.line, jump.query);
      }, 60);
    }
  }
  function onEditorChange() {
    if (disposed) return;
    if (!cur.dirty) { cur.dirty = true; paint(); }
    noteFindTextChanged();
  }
  // 文本两种状态：'hl' = 只读（CodeMirror readOnly），'edit' = 可编辑。
  // 语法着色由 CM 模式负责，只读态照样有颜色；切换只改 readOnly，不动内容。
  function applyTextMode(mode) {
    cur.mode = mode;
    if (cm) {
      cm.setOption('readOnly', mode === 'hl');
      try { cm.focus(); } catch (e) { wbWarn(e) }
    } else if (taEl) {
      try { taEl.focus(); } catch (e) { wbWarn(e) }
    }
    paint();
  }

  // ---- 文件内查找（Ctrl+F，2026-11-24 起改走 CodeMirror）----
  // 作用域只有当前编辑器。匹配全部高亮、当前命中单独标色；导航（Enter / ↑ / ↓）才选中命中，
  // 文档变更触发的重搜只刷新高亮与计数，绝不抢光标。⛔ 不读盘、不调用全局搜索、不改文件。
  const FIND_MAX = 2000;
  const FIND_MARK_MAX = 1000;   // 实际画高亮的匹配数上限：大文件 + 超长列表时别一次 markText 上千个
  function resetFindState() {
    if (find.timer) { clearTimeout(find.timer); find.timer = 0; }
    clearFindMarks();
    find.open = false; find.query = ''; find.matches = []; find.index = -1; find.truncated = false; find.dirty = false;
    find.bar = null; find.input = null; find.countEl = null; find.prev = null; find.next = null;
    find.caseBtn = null; find.closeBtn = null;
    if (B && B.find) B.find.classList.remove('is-active');
  }
  function escapeFindRe(s) {
    return String(s == null ? '' : s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  function clearFindMarks() {
    if (find.curMark) { try { find.curMark.clear(); } catch (e) { wbWarn(e) } find.curMark = null; }
    (find.marks || []).forEach(function (m) { try { m.clear(); } catch (e) { wbWarn(e) } });
    find.marks = [];
  }
  function applyFindMarks() {
    clearFindMarks();
    if (!cm || !find.open || find.dirty || !find.matches.length) return;
    const limit = Math.min(find.matches.length, FIND_MARK_MAX);
    for (let i = 0; i < limit; i++) {
      if (i === find.index) continue;   // 当前命中单独标
      const m = find.matches[i];
      find.marks.push(cm.markText(cm.posFromIndex(m.start), cm.posFromIndex(m.end), { className: 'view-find-hit' }));
    }
    updateFindActive();
  }
  function updateFindActive() {
    if (find.curMark) { try { find.curMark.clear(); } catch (e) { wbWarn(e) } find.curMark = null; }
    if (!cm || find.index < 0 || find.index >= find.matches.length) return;
    const m = find.matches[find.index];
    find.curMark = cm.markText(cm.posFromIndex(m.start), cm.posFromIndex(m.end), { className: 'view-find-hit view-find-cur' });
  }
  function updateFindCount() {
    if (!find.countEl) return;
    const q = String(find.input ? find.input.value : find.query || '');
    find.query = q;
    const has = find.matches.length > 0;
    if (!q) find.countEl.textContent = '';
    else if (find.dirty) find.countEl.textContent = '…';
    else if (!has) find.countEl.textContent = '无结果';
    else find.countEl.textContent = (find.index + 1) + '/' + find.matches.length + (find.truncated ? '+' : '');
    find.countEl.classList.toggle('is-bad', !!q && !find.dirty && !has);
    if (find.prev) find.prev.disabled = !has;
    if (find.next) find.next.disabled = !has;
  }
  function lineNumberAt(text, offset) {
    let line = 1;
    const stop = Math.max(0, Math.min(offset, text.length));
    for (let i = 0; i < stop; i++) if (text.charCodeAt(i) === 10) line++;
    return line;
  }
  function scrollToFindMatch(selectMatch) {
    if (!find.matches.length || find.index < 0) return;
    const m = find.matches[find.index];
    // 文档变更触发的重搜（selectMatch=false）只刷新高亮，绝不抢光标 / 选字，
    // 否则用户点别处接着打字时，命中词会被重新选中、把输入顶成替换（2026-11-25 修复）。
    if (selectMatch === false) { updateFindActive(); return; }
    if (cm) {
      const from = cm.posFromIndex(m.start);
      const to = cm.posFromIndex(m.end);
      try { cm.focus(); } catch (e) { wbWarn(e) }
      cm.setSelection(from, to);
      cm.scrollIntoView({ from: from, to: to }, 80);
    } else if (taEl) {
      const text = editorText();
      const line = lineNumberAt(text, m.start);
      const lineStart = text.lastIndexOf('\n', Math.max(0, m.start - 1)) + 1;
      const col = Math.max(0, m.start - lineStart);
      try { taEl.focus(); taEl.setSelectionRange(m.start, m.end); } catch (e) { wbWarn(e) }
      const lh = parseFloat(getComputedStyle(taEl).lineHeight) || 24;
      const cw = (parseFloat(getComputedStyle(taEl).fontSize) || 14) * 0.6;
      taEl.scrollTop = Math.max(0, (line - 1) * lh - taEl.clientHeight / 3);
      taEl.scrollLeft = Math.max(0, col * cw - taEl.clientWidth / 3);
    }
    updateFindActive();
  }
  function runFind(keepIndex, selectMatch) {
    if (!taEl) return;
    const prev = find.index;
    const q = String(find.input ? find.input.value : '');
    find.query = q;
    find.dirty = false;
    find.matches = [];
    find.index = -1;
    find.truncated = false;
    clearFindMarks();
    if (q) {
      const text = editorText();
      let re = null;
      try { re = new RegExp(escapeFindRe(q), find.caseSensitive ? 'g' : 'gi'); } catch (e) { re = null; }
      if (re) {
        let m;
        while ((m = re.exec(text)) !== null) {
          if (!m[0]) { re.lastIndex++; continue; }
          find.matches.push({ start: m.index, end: m.index + m[0].length });
          if (find.matches.length >= FIND_MAX) { find.truncated = true; break; }
        }
      }
      if (find.matches.length) {
        let idx = 0;
        if (keepIndex && prev >= 0) idx = Math.min(prev, find.matches.length - 1);
        else {
          const base = cm ? cm.indexFromPos(cm.getCursor('from')) : (cur.mode === 'edit' ? Number(taEl.selectionStart) || 0 : 0);
          let at = -1;
          for (let i = 0; i < find.matches.length; i++) {
            if (find.matches[i].start >= base) { at = i; break; }
          }
          idx = at >= 0 ? at : 0;
        }
        find.index = idx;
      }
    }
    applyFindMarks();
    updateFindCount();
    if (find.matches.length) scrollToFindMatch(selectMatch);
  }
  function scheduleFind(keepIndex, selectMatch) {
    if (find.timer) { clearTimeout(find.timer); find.timer = 0; }
    find.timer = setTimeout(function () {
      find.timer = 0;
      if (!find.open || disposed) return;
      runFind(keepIndex, selectMatch);
    }, 180);
  }
  function noteFindTextChanged() {
    if (!find.open) return;
    find.dirty = true;
    find.matches = [];
    find.index = -1;
    clearFindMarks();
    updateFindCount();
    scheduleFind(false, false);   // 文档被改动了：只重算高亮与计数，不抢光标 / 不跳滚动
  }
  function openFind() {
    if (!find.bar || !find.input) return;
    find.open = true;
    find.bar.classList.remove('is-hidden');
    if (B.find) B.find.classList.add('is-active');
    try { find.input.focus(); find.input.select(); } catch (e) { wbWarn(e) }
    if (find.input.value) {
      if (!find.matches.length) { find.dirty = true; updateFindCount(); }
      scheduleFind(true);
    } else updateFindCount();
  }
  function closeFind() {
    if (!find.open) return;
    find.open = false;
    if (find.timer) { clearTimeout(find.timer); find.timer = 0; }
    find.matches = []; find.index = -1; find.truncated = false; find.dirty = false;
    clearFindMarks();
    updateFindCount();
    if (find.bar) find.bar.classList.add('is-hidden');
    if (B.find) B.find.classList.remove('is-active');
    if (cm) { try { cm.focus(); } catch (e) { wbWarn(e) } }
    else if (taEl) { try { taEl.focus({ preventScroll: true }); } catch (e) { wbWarn(e) } }
  }
  function ensureFindResults(keepIndex) {
    if (!find.input) return;
    if (find.timer || find.query !== find.input.value) {
      if (find.timer) { clearTimeout(find.timer); find.timer = 0; }
      runFind(!!keepIndex);
    }
  }
  function moveFind(delta) {
    const hadMatches = find.matches.length;
    ensureFindResults(false);
    if (!find.matches.length) return;
    if (!hadMatches) {
      // 刚搜完（输入后立刻按 Enter）：先停在第一个 / 最后一个，不要再多跳一格
      if (delta < 0) find.index = find.matches.length - 1;
      updateFindCount();
      scrollToFindMatch();
      return;
    }
    find.index = (find.index + delta + find.matches.length) % find.matches.length;
    updateFindCount();
    scrollToFindMatch();
  }
  function buildFindBar(wrap) {
    const bar = el('div', 'view-find is-hidden');
    const input = el('input', 'view-find-input');
    input.type = 'text';
    input.placeholder = '在文件内查找…';
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', '在文件内查找');
    const count = el('span', 'view-find-count', '');
    const mk = function (label, title) {
      const b = el('button', 'view-find-btn', label);
      b.type = 'button'; b.title = title; return b;
    };
    const prev = mk('↑', '上一个（Shift+Enter）');
    const next = mk('↓', '下一个（Enter）');
    const caseBtn = mk('Aa', '区分大小写');
    const close = mk('✕', '关闭查找（Esc）');
    bar.appendChild(input); bar.appendChild(count); bar.appendChild(prev); bar.appendChild(next);
    bar.appendChild(caseBtn); bar.appendChild(close);
    find.bar = bar; find.input = input; find.countEl = count;
    find.prev = prev; find.next = next; find.caseBtn = caseBtn; find.closeBtn = close;
    input.addEventListener('input', function () {
      find.query = input.value;
      find.dirty = false;
      if (!find.query) {
        if (find.timer) { clearTimeout(find.timer); find.timer = 0; }
        find.matches = []; find.index = -1; find.truncated = false;
        clearFindMarks(); updateFindCount();
      } else {
        find.dirty = true;
        find.matches = []; find.index = -1; find.truncated = false;
        clearFindMarks();
        updateFindCount();
        scheduleFind(false);
      }
    });
    input.addEventListener('keydown', function (ev) {
      ev.stopPropagation();
      if (ev.key === 'Escape') { ev.preventDefault(); closeFind(); return; }
      if (ev.key === 'Enter') { ev.preventDefault(); moveFind(ev.shiftKey ? -1 : 1); }
    });
    [prev, next, caseBtn].forEach(function (b) {
      b.addEventListener('mousedown', function (ev) { ev.preventDefault(); });  // 点按钮不把焦点从输入框抢走
    });
    prev.addEventListener('click', function () { moveFind(-1); });
    next.addEventListener('click', function () { moveFind(1); });
    caseBtn.addEventListener('click', function () {
      find.caseSensitive = !find.caseSensitive;
      caseBtn.classList.toggle('is-on', find.caseSensitive);
      caseBtn.title = find.caseSensitive ? '区分大小写：开（点击切换）' : '区分大小写：关（点击切换）';
      if (find.input && find.input.value) scheduleFind(true);
    });
    close.addEventListener('click', function () { closeFind(); });
    bar.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') { ev.preventDefault(); closeFind(); }
    });
    wrap.appendChild(bar);
    find.caseSensitive = false;
    caseBtn.classList.remove('is-on');
    updateFindCount();
  }
  function onFindKey(ev) {
    if (disposed) return;
    if (ev.key === 'Escape' && find.open) { ev.preventDefault(); ev.stopPropagation(); closeFind(); return; }
    if (!(ev.ctrlKey || ev.metaKey) || ev.altKey || ev.shiftKey) return;  // Ctrl+Shift+F 留给全局搜索
    if (String(ev.key || '').toLowerCase() !== 'f') return;
    if (cur.kind !== 'text' || !taEl) return;
    ev.preventDefault();
    ev.stopPropagation();
    openFind();
  }

  // ---- git diff：只读着色视图（2026-11-12 宿主反馈「预览里没有颜色区分」）----
  //   为什么不用 textarea：diff 的价值全在 "+/-"，文本框只能一片同色；而且临时 diff 本来也不该改。
  //   一行一个 div，按行的语义上色：文件头/索引（暗）、@@ 位置块（强调）、新增（绿）、删除（红）。
  //   内容是 diff 原文，不解释、不改写；要看代码本体请去文件面板。
  function diffLineCls(ln) {
    const s = String(ln == null ? '' : ln);
    if (/^###/.test(s)) return 'is-sec';                       // main.js 写的「### 已暂存 / ### 未暂存」
    if (/^(diff --git|\+\+\+ |--- |index |new file|deleted file|rename |similarity |Binary files|# )/.test(s)) return 'is-meta';
    if (s.indexOf('@@') === 0) return 'is-hunk';
    if (s.charAt(0) === '+') return 'is-add';
    if (s.charAt(0) === '-') return 'is-del';
    return '';
  }
  async function openDiffText(p) {
    const stone = ++readSeq;
    card('⏳', '正在读：' + flowPathParts(p).file, '', p);
    if (!F || !F.read) { needRestart(p); return; }
    let r = null;
    try { r = await F.read(p); } catch (e) { r = { ok: false, err: String((e && e.message) || e) }; }
    if (disposed || stone !== readSeq) return;
    if (!r || !r.ok) { card('⚠', '读不到这份 diff', (r && r.err) || '', p); return; }
    clearBody();
    const box = el('div', 'view-diff');
    const lines = String(r.text == null ? '' : r.text).split(/\r?\n/);
    lines.forEach((ln) => {
      box.appendChild(el('div', 'view-diff-line ' + diffLineCls(ln), ln === '' ? ' ' : ln));
    });
    bodyBox.appendChild(box); inner = box;
    cur.size = r.size || 0; cur.mtime = r.mtime || 0; cur.dirty = false;
    remember(p);
    paint();
    say(lines.length + ' 行 · 只读 diff（绿 = 新增，红 = 删除，蓝 = 位置块）', '', 6000);
  }

  /* ══════════════ 两栏 diff（2026-12-01 宿主：「C，像 IDEA 那样左右两栏」）══════════════
     数据来自 main.js 的 kun:git:diff2 —— 只回 git 算好的补丁（--unified=3），排版在这儿做：
     把 hunk 里的 - 段 / + 段按行配对成「左旧 | 右新」，两个 hunk 之间的未改动区折叠成一条说明。
     为什么不自算行级 diff：git 已经算过一遍，前端再算会和 git 的判定打架；而且大文件会卡死。 */
  // 补丁 → 行模型。row.type：ctx 未改 / mod 两侧都变 / del 只在左 / add 只在右 / gap 折叠
  function parsePatchRows(patch) {
    const lines = String(patch || '').split(/\r?\n/);
    const rows = [];
    let i = 0;
    while (i < lines.length && !/^@@/.test(lines[i])) i++;      // 跳过 diff --git / index / --- / +++
    let lastOld = 0;
    while (i < lines.length) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(lines[i]);
      if (!m) { i++; continue; }
      const oldStart = Number(m[1]);
      if (oldStart - 1 > lastOld) rows.push({ type: 'gap', count: oldStart - 1 - lastOld });
      let o = oldStart, n = Number(m[3]);
      i++;
      const del = [], add = [];
      const flush = () => {
        const k = Math.max(del.length, add.length);
        for (let j = 0; j < k; j++) {
          const d = del[j], a = add[j];
          rows.push({
            type: d && a ? 'mod' : (d ? 'del' : 'add'),
            oldNo: d ? d.no : 0, left: d ? d.t : '',
            newNo: a ? a.no : 0, right: a ? a.t : ''
          });
        }
        del.length = 0; add.length = 0;
      };
      while (i < lines.length && !/^@@/.test(lines[i])) {
        const L = lines[i];
        if (L === '' || L.charAt(0) === '\\') { i++; continue; }   // 末尾空行 / "\ No newline"
        if (L.charAt(0) === '+') { add.push({ no: n++, t: L.slice(1) }); i++; continue; }
        if (L.charAt(0) === '-') { del.push({ no: o++, t: L.slice(1) }); i++; continue; }
        flush();
        rows.push({ type: 'ctx', oldNo: o++, left: L.slice(1), newNo: n++, right: L.slice(1) });
        i++;
      }
      flush();
      lastOld = o - 1;
    }
    return rows;
  }
  async function openDiff2(p, o) {
    const pl = (o && o.payload) || {};
    const host = shell('view-d2');
    const headEl = el('div', 'd2-head');
    headEl.appendChild(el('span', 'd2-file', pl.file || (p ? flowPathParts(p).file : '')));
    const metaEl = el('span', 'd2-meta', '读取中…');
    headEl.appendChild(metaEl);
    const acts = el('div', 'd2-acts');
    const bPrev = el('button', 'd2-nav', '↑ 上一处');
    const bNext = el('button', 'd2-nav', '↓ 下一处');
    acts.appendChild(bPrev); acts.appendChild(bNext);
    headEl.appendChild(acts);
    host.appendChild(headEl);
    const bodyEl = el('div', 'd2-body');
    host.appendChild(bodyEl);
    bodyEl.appendChild(el('div', 'd2-note', '正在取两个版本…'));
    const g = window.app && window.app.git;
    if (!g || !g.diff2) { bodyEl.innerHTML = ''; bodyEl.appendChild(el('div', 'd2-note', '这次启动的界面还没有两栏 diff 能力 ⇒ 重启一次工作台')); return; }
    let r = null;
    try { r = await g.diff2(pl.repo || '', pl.file || p || '', { hash: pl.hash || '', where: pl.where || 'commit' }); }
    catch (e) { r = { ok: false, err: String((e && e.message) || e) }; }
    if (disposed || cur.kind !== 'diff2') return;
    bodyEl.innerHTML = '';
    if (!r || !r.ok) { bodyEl.appendChild(el('div', 'd2-note', '✗ ' + ((r && r.err) || '取不到两栏 diff'))); return; }
    metaEl.textContent = r.leftLabel + '  ↔  ' + r.rightLabel + (r.where === 'worktree' ? '（与磁盘比）' : '（相邻两版）');
    if (r.binary) { bodyEl.appendChild(el('div', 'd2-note', '二进制文件，没有行级差异（要用系统程序看内容）。')); return; }
    const rows = parsePatchRows(r.patch);
    if (!rows.length) { bodyEl.appendChild(el('div', 'd2-note', '两个版本内容相同（可能只是重命名 / 权限变化）。')); return; }
    // 统计与渲染
    let adds = 0, dels = 0;
    const frag = document.createDocumentFragment();
    rows.forEach((row) => {
      if (row.type === 'gap') {
        frag.appendChild(el('div', 'd2-gap', '⋯ ' + row.count + ' 行未改动 ⋯'));
        return;
      }
      const line = el('div', 'd2-row' + (row.type === 'ctx' ? '' : ' is-chg') + ' is-' + row.type);
      line.appendChild(el('span', 'd2-no', row.oldNo ? String(row.oldNo) : ''));
      line.appendChild(el('span', 'd2-c d2-l' + (row.oldNo ? '' : ' is-empty'), row.left === '' ? ' ' : row.left));
      line.appendChild(el('span', 'd2-no', row.newNo ? String(row.newNo) : ''));
      line.appendChild(el('span', 'd2-c d2-r' + (row.newNo ? '' : ' is-empty'), row.right === '' ? ' ' : row.right));
      if (row.type === 'add') adds++;
      else if (row.type === 'del') dels++;
      else if (row.type === 'mod') { adds++; dels++; }
      frag.appendChild(line);
    });
    bodyEl.appendChild(frag);
    metaEl.textContent += '  ·  +' + adds + ' −' + dels;
    // 上/下一处：只在改动行之间跳，滚到视口中间
    let at = -1;
    const jump = (delta) => {
      const list = bodyEl.querySelectorAll('.d2-row.is-chg');
      if (!list.length) return;
      at = Math.max(0, Math.min(list.length - 1, at + delta));
      const node = list[at];
      const top = node.offsetTop - bodyEl.clientHeight / 3;
      bodyEl.scrollTop = Math.max(0, top);
      Array.prototype.forEach.call(bodyEl.querySelectorAll('.d2-row.is-hit'), (x) => x.classList.remove('is-hit'));
      node.classList.add('is-hit');
    };
    bPrev.addEventListener('click', () => jump(-1));
    bNext.addEventListener('click', () => jump(1));
    cur.dirty = false;
    cur.size = r.bytes || 0;
    paint();
    say(rows.length + ' 行 · 左 = ' + r.leftLabel + '，右 = ' + r.rightLabel, '', 6000);
  }

  /* ══════════════ 冲突合并编辑器（2026-12-01 宿主：选文件 → 手动解决 → 继续合并）══════════════
     参考 IDEA 的 Merge 对话框，但按面板宽度做了取舍：
     · 上方 = 当前冲突块的「本地版 / 远程版」对照（跟着光标走，不用横向拖三条竖栏）；
     · 下方 = 结果编辑器（全文可改），冲突标记就在里面，用本地 / 用远程 / 都保留 三个键按块替换；
     · 保存并标记 = 写盘 + git add；全部文件标记完，回 Git 面板点「完成合并」。
     ⛔ 不再用 stash 中转：冲突现场就是工作区里的文件 + 索引三份，编辑器直接改这一份。 */
  function parseConflicts(text) {
    const s = String(text || '');
    const lines = s.split('\n');
    const offs = [];
    let acc = 0;
    lines.forEach((L) => { offs.push(acc); acc += L.length + 1; });
    const blocks = [];
    let i = 0;
    while (i < lines.length) {
      if (!/^<{7}( |$)/.test(lines[i])) { i++; continue; }
      const start = offs[i];
      const ours = [];
      let j = i + 1;
      while (j < lines.length && !/^={7}$/.test(lines[j]) && !/^\|{7}( |$)/.test(lines[j])) { ours.push(lines[j]); j++; }
      let base = null;
      if (j < lines.length && /^\|{7}( |$)/.test(lines[j])) {
        base = []; j++;
        while (j < lines.length && !/^={7}$/.test(lines[j])) { base.push(lines[j]); j++; }
      }
      if (j >= lines.length) break;
      j++;                                        // =======
      const theirs = [];
      while (j < lines.length && !/^>{7}( |$)/.test(lines[j])) { theirs.push(lines[j]); j++; }
      if (j >= lines.length) break;
      blocks.push({ start: start, end: offs[j] + lines[j].length + (j < lines.length - 1 ? 1 : 0), ours: ours, base: base, theirs: theirs });
      i = j + 1;
    }
    return blocks;
  }
  function mergeBlockAt(blocks, pos) {
    for (let i = 0; i < blocks.length; i++) if (pos >= blocks[i].start && pos <= blocks[i].end) return i;
    for (let i = 0; i < blocks.length; i++) if (blocks[i].start > pos) return i;
    return blocks.length - 1;
  }
  async function openMerge(p, o) {
    const pl = (o && o.payload) || {};
    const repo = String(pl.repo || '');
    const file = String(pl.file || '');
    const host = shell('view-merge');
    host.appendChild(el('div', 'mg-note', '正在读冲突文件…'));
    const g = window.app && window.app.git;
    if (!g || !g.conflictDetail) { host.innerHTML = ''; host.appendChild(el('div', 'mg-note', '这次启动的界面还没有合并编辑器能力 ⇒ 重启一次工作台')); return; }
    let r = null;
    try { r = await g.conflictDetail(repo, file); } catch (e) { r = { ok: false, err: String((e && e.message) || e) }; }
    if (disposed || cur.kind !== 'merge') return;
    if (!r || !r.ok) { host.innerHTML = ''; host.appendChild(el('div', 'mg-note', '✗ ' + ((r && r.err) || '读不到冲突文件'))); return; }
    if (r.binary) { host.innerHTML = ''; host.appendChild(el('div', 'mg-note', '二进制文件冲突：只能用「本地版 / 远程版」整份选一侧（在 Git 面板的冲突卡上点）。')); return; }
    host.innerHTML = '';
    const eol = /\r\n/.test(r.merged) ? '\r\n' : '\n';
    const text = r.merged.split(eol).join('\n');
    // 1) 顶部：文件 + 冲突位置 + 动作
    const headEl = el('div', 'mg-head');
    headEl.appendChild(el('span', 'mg-file', file));
    const posEl = el('span', 'mg-pos', '');
    headEl.appendChild(posEl);
    const acts = el('div', 'mg-acts');
    const bPrev = el('button', 'd2-nav', '↑ 上一处');
    const bNext = el('button', 'd2-nav', '↓ 下一处');
    const bOurs = el('button', 'mg-pick', '用本地');
    const bTheirs = el('button', 'mg-pick', '用远程');
    const bBoth = el('button', 'mg-pick', '都保留');
    const bSave = el('button', 'mg-save', '保存并标记已解决');
    bOurs.title = '把光标所在的冲突块换成「本地版」（当前分支这一份）';
    bTheirs.title = '把光标所在的冲突块换成「远程版」（合进来的那一份）';
    bBoth.title = '两边都留下：本地在前、远程在后（块里内容互不覆盖时用）';
    bSave.title = '写入文件并 git add 标记已解决；全部文件都标记后回 Git 面板点「完成合并」';
    [bPrev, bNext, bOurs, bTheirs, bBoth, bSave].forEach((b) => acts.appendChild(b));
    headEl.appendChild(acts);
    host.appendChild(headEl);
    // 2) 当前块的左右对照
    const ref = el('div', 'mg-ref');
    const mkSide = (label) => {
      const box = el('div', 'mg-side');
      box.appendChild(el('div', 'mg-side-h', label));
      const code = el('pre', 'mg-code', '');
      box.appendChild(code);
      ref.appendChild(box);
      return code;
    };
    const leftCode = mkSide('本地版（当前分支）');
    const rightCode = mkSide('远程版（合进来）');
    host.appendChild(ref);
    // 3) 结果编辑器
    const editBox = el('div', 'mg-edit');
    const ta = el('textarea', 'mg-ta');
    ta.value = text;
    ta.spellcheck = false;
    ta.setAttribute('wrap', 'off');
    editBox.appendChild(ta);
    host.appendChild(editBox);
    const state = { blocks: [], idx: -1 };
    function refresh() {
      state.blocks = parseConflicts(ta.value);
      if (!state.blocks.length) {
        posEl.textContent = '没有冲突标记（可以保存了）';
        leftCode.textContent = '—';
        rightCode.textContent = '—';
        bPrev.disabled = bNext.disabled = bOurs.disabled = bTheirs.disabled = bBoth.disabled = true;
        return;
      }
      state.idx = mergeBlockAt(state.blocks, ta.selectionStart);
      const b = state.blocks[state.idx];
      posEl.textContent = '第 ' + (state.idx + 1) + ' / ' + state.blocks.length + ' 处冲突';
      leftCode.textContent = b.ours.length ? b.ours.join('\n') : '（这一侧没有内容 / 已删除）';
      rightCode.textContent = b.theirs.length ? b.theirs.join('\n') : '（这一侧没有内容 / 已删除）';
      bPrev.disabled = bNext.disabled = bOurs.disabled = bTheirs.disabled = bBoth.disabled = false;
    }
    function applyPick(which) {
      refresh();
      if (!state.blocks.length) { say('没有冲突标记了', 'warn'); return; }
      const b = state.blocks[state.idx];
      const lines = which === 'ours' ? b.ours : (which === 'theirs' ? b.theirs : b.ours.concat(b.theirs));
      const trailing = b.end < ta.value.length ? '\n' : '';
      const repl = lines.length ? lines.join('\n') + trailing : '';
      const before = ta.value.slice(0, b.start);
      ta.value = before + repl + ta.value.slice(b.end);
      const caret = before.length + repl.length;
      ta.setSelectionRange(caret, caret);
      cur.dirty = true;
      refresh();
    }
    function jump(delta) {
      refresh();
      if (!state.blocks.length) return;
      const j = Math.max(0, Math.min(state.blocks.length - 1, state.idx + delta));
      const b = state.blocks[j];
      ta.focus();
      ta.setSelectionRange(b.start, b.end);
      const ratio = b.start / Math.max(1, ta.value.length);
      ta.scrollTop = Math.max(0, ratio * ta.scrollHeight - ta.clientHeight / 2);
      refresh();
    }
    bPrev.addEventListener('click', () => jump(-1));
    bNext.addEventListener('click', () => jump(1));
    bOurs.addEventListener('click', () => applyPick('ours'));
    bTheirs.addEventListener('click', () => applyPick('theirs'));
    bBoth.addEventListener('click', () => applyPick('both'));
    ta.addEventListener('input', () => { cur.dirty = true; refresh(); });
    ta.addEventListener('click', refresh);
    ta.addEventListener('keyup', refresh);
    bSave.addEventListener('click', async () => {
      const left = parseConflicts(ta.value);
      if (left.length && window.__wbConfirm) {
        const ok = await window.__wbConfirm({
          kind: 'warn', icon: 'warn', title: '还有 ' + left.length + ' 处冲突没处理',
          message: '直接保存会把 <<<<<<< / ======= / >>>>>>> 一起写进文件，提交上去就是坏代码。',
          okText: '仍然保存', cancelText: '回去处理'
        });
        if (!ok) return;
      }
      bSave.disabled = true;
      let w = null;
      try { w = await g.conflictResolve(repo, file, ta.value); } catch (e) { w = { ok: false, err: String((e && e.message) || e) }; }
      bSave.disabled = false;
      if (!w || !w.ok) { say('✗ ' + ((w && w.err) || '保存失败'), 'bad', 9000); return; }
      cur.dirty = false;
      say('已保存并标记已解决：' + file + (w.leftoverMarkers ? '（注意：文件里还留着冲突标记）' : ''), w.leftoverMarkers ? 'warn' : 'ok', 8000);
      if (window.__kunGitReload) { try { window.__kunGitReload(); } catch (e) { wbWarn(e); } }
    });
    refresh();
    cur.dirty = false;
    cur.payload = pl;
    paint();
    say('冲突 ' + state.blocks.length + ' 处：光标放到哪一处，上面就显示哪一处的本地 / 远程；改完点「保存并标记已解决」', '', 9000);
  }

  function openImage(p) {
    clearBody();
    const img = el('img', 'view-img');
    img.alt = flowPathParts(p).file;
    // ★ 本地图片**优先走宿主 IPC 读成 data: URL**（app.oa.image，上限 12MB）——跟文件面板的大图同一条路。
    //   为什么不让 file:// 先试：2026-09-26 用户实测"预览里本地图打不开"，而 data: 这条路一直是通的
    //   （data: 是 CSP 一直放行的源；file:// 在不同内核/CSP 组合下不一定通）。IPC 读不了（比如 >12MB）再退回 file://。
    const K = window.app && window.app.oa;
    let imgTriedFile = false;
    const useFile = () => {
      if (imgTriedFile || disposed) return;
      imgTriedFile = true;
      img.src = fileUrl(p);
      img.addEventListener('error', () => {
        if (disposed) return;
        say('图片没显示出来：文件不在、或者它其实不是图片'
          + '（名字以 ._ 开头的是 macOS 元数据文件，4KB 左右，不是图）', 'bad');
      }, { once: true });
    };
    if (K && K.image && p) {
      Promise.resolve(K.image(p)).then(r => {
        if (disposed) return;
        if (r && r.ok && r.dataUrl) img.src = r.dataUrl;
        else useFile();                                  // 读不到（例如超过 12MB）⇒ 退回 file://
      }).catch(useFile);
    } else {
      useFile();
    }
    bodyBox.appendChild(img); inner = img;
    // ★ 滚轮放大 / 拖动平移 / 双击复原（2026-09-26 用户要求："显示图片时可以滚轮放大缩小看细节"）
    //   做法：只动图片自己的 transform —— translate(tx,ty) scale(z)，原点固定 0 0（不动面板布局）。
    //   滚轮以**光标所在的那个点**为锚（缩放时它在屏幕上原地不动，否则一放大就跑偏，细节没法看）：
    //   锚点坐标要的是"没缩放时的矩形"，所以量之前先把 transform 摘掉再量，同一帧内改回去（不闪屏）。
    //   监听挂在 bodyBox 上（图片小的时候，边上的黑边也能滚），换文件时由 clearBody 统一摘掉。
    img.style.transformOrigin = '0 0';
    img.style.cursor = 'zoom-in';
    let z = 1, tx = 0, ty = 0, lastPct = 100, dragging = false, lx = 0, ly = 0;
    const applyT = () => { img.style.transform = 'translate(' + tx + 'px,' + ty + 'px) scale(' + z + ')'; };
    const baseRect = () => {
      const keep = img.style.transform;
      img.style.transform = 'none';
      const r = img.getBoundingClientRect();
      img.style.transform = keep;
      return r;
    };
    const onWheel = (e) => {
      if (!img.clientWidth) return;
      e.preventDefault();                                   // 别让面板/页面跟着滚
      const r = baseRect();
      const cx = e.clientX - r.left, cy = e.clientY - r.top;
      const nz = Math.min(20, Math.max(0.2, z * Math.exp(-e.deltaY * 0.0016)));
      if (nz === z) return;
      tx += cx * (z - nz);                                  // 光标那个点原地不动（推导见上）
      ty += cy * (z - nz);
      z = nz; applyT();
      img.style.cursor = z > 1.01 ? 'grab' : 'zoom-in';
      const pct = Math.round(z * 100);
      if (pct !== lastPct) {                                // 别每个滚轮事件都刷状态行
        lastPct = pct;
        say('缩放 ' + pct + '%' + (z > 1.01 ? ' · 按住拖动平移 · 双击复原' : ''), '', 1400);
      }
    };
    const onDown = (e) => {
      if (z <= 1.01 || e.button !== 0) return;              // 没放大 = 不拖动（保持原来的选中/拖拽行为）
      dragging = true; lx = e.clientX; ly = e.clientY;
      img.style.cursor = 'grabbing';
      try { bodyBox.setPointerCapture(e.pointerId); } catch (err) { wbWarn(err) }
      e.preventDefault();
    };
    const onMove = (e) => {
      if (!dragging) return;
      tx += e.clientX - lx; ty += e.clientY - ly;
      lx = e.clientX; ly = e.clientY;
      applyT();
    };
    const onUp = () => { if (!dragging) return; dragging = false; img.style.cursor = z > 1.01 ? 'grab' : 'zoom-in'; };
    const onDbl = () => {
      z = 1; tx = 0; ty = 0; applyT(); lastPct = 100;
      img.style.cursor = 'zoom-in';
      say('已复原成适应窗口（滚轮放大，放大后按住拖动看细节）', '', 1600);
    };
    bodyBox.addEventListener('wheel', onWheel, { passive: false });
    bodyBox.addEventListener('pointerdown', onDown);
    bodyBox.addEventListener('pointermove', onMove);
    bodyBox.addEventListener('pointerup', onUp);
    bodyBox.addEventListener('pointercancel', onUp);
    bodyBox.addEventListener('dblclick', onDbl);
    bodyHooks.push(() => {
      bodyBox.removeEventListener('wheel', onWheel);
      bodyBox.removeEventListener('pointerdown', onDown);
      bodyBox.removeEventListener('pointermove', onMove);
      bodyBox.removeEventListener('pointerup', onUp);
      bodyBox.removeEventListener('pointercancel', onUp);
      bodyBox.removeEventListener('dblclick', onDbl);
    });
    remember(p);
    paint();
  }
  function openMedia(p, kind) {
    clearBody();
    const v = el(kind === 'audio' ? 'audio' : 'video', 'view-media-el');
    v.controls = true;
    v.src = fileUrl(p);
    bodyBox.appendChild(v); inner = v;
    remember(p);
    paint();
  }
  function openWeb(src) {
    clearBody();
    const wv = document.createElement('webview');
    wv.setAttribute('partition', 'persist:view-' + pid.replace(/[^A-Za-z0-9_-]/g, '_'));
    wv.setAttribute('allowpopups', '');
    wv.setAttribute('src', src);
    wv.className = 'view-web';
    bodyBox.appendChild(wv); inner = wv;
    if (cur.path) remember(cur.path);
    paint();
  }
  // ---- PDF：用内核自带的 PDF 阅读器（<webview> 载 file://）----
  // 为什么不自己解析：Electron 自带 Chromium 的 PDF 查看器，翻页 / 缩放 / 搜索 / 打印都是现成的。
  // 万一这台机器上没出图（少数情况），工具栏的「🖥 系统打开」是兜底。
  function openPdf(p) {
    clearBody();
    const wv = document.createElement('webview');
    wv.setAttribute('partition', 'persist:view-' + pid.replace(/[^A-Za-z0-9_-]/g, '_'));
    wv.setAttribute('src', fileUrl(p));
    wv.className = 'view-web';
    bodyBox.appendChild(wv); inner = wv;
    remember(p);
    paint();
    say('PDF：用页面自带的工具条翻页/缩放；没显示出来就点「🖥 系统打开」', '', 6000);
  }
  // ---- Office / WPS 文档（★2026-10-13 升级：从"只能说怎么打开"变成"真能看"）----
  // 旧版只摊一张说明卡。现在先让主进程借本机装的 Office 把它转成 PDF（按文件缓存），
  //   转成功就直接喂给内核自带 PDF 阅读器 ⇒ Word / Excel / PPT 在这里就能看，版式是 Office 自己排的。
  // 转不动（.wps/.et/.dps 这类 WPS 私有格式、本机没装 Office、或主进程还是旧的）才退回那张说明卡，
  //   并把**具体原因**印在卡上 —— 用户明确要求"不要白屏、不要静默失败"。
  function openOffice(p) {
    const api = (window.app && window.app.file) || null;
    if (!api || typeof api.toPdf !== 'function') {
      openOfficeCard(p, '当前主进程还是旧的（没有 doc→PDF 接口）—— 重启一次 GUI 就能在这里内嵌预览');
      return;
    }
    clearBody();
    const stone = ++officeStone;        // clearBody 之后再取号：此后任何一次换内容都会让它作废
    const wrap = el('div', 'view-doc');
    wrap.appendChild(el('pre', 'view-doc-pre',
      '正在把这份 .' + extOf(p) + ' 转成 PDF 预览…\n\n'
      + '· 借本机装的 Office 转一次；第一次大约几秒，转完按文件缓存，再打开就是秒开\n'
      + '· 版式由 Office 自己排，跟原文件一致（翻页/缩放/搜索都用 PDF 阅读器那套）\n'
      + '· 不想等：直接点工具栏「🖥 系统打开」'));
    bodyBox.appendChild(wrap); inner = wrap;
    if (cur.path) remember(cur.path);
    paint();
    say('转换中…', '', 0);
    Promise.resolve(api.toPdf(p)).then(function (r) {
      if (disposed || stone !== officeStone) return;        // 期间切到别的文件了 ⇒ 丢掉这次结果
      if (r && r.ok && r.pdf) {
        openPdf(r.pdf);
        // openPdf 会把"上次看的文件"记成 %TEMP% 里那份转换产物 —— 这里改回**原始文档**：
        // 否则下次开面板会去恢复一个临时 PDF（临时目录一清就找不到，还会让人以为在预览 PDF）。
        remember(p);
        say(r.cached ? 'PDF（缓存命中）· 翻页/缩放用页面自带工具条' : '已转成 PDF 预览 · 下次打开秒开', '', 5000);
        return;
      }
      openOfficeCard(p, String((r && r.err) || '转换成 PDF 失败'));
    }).catch(function (e) {
      if (disposed || stone !== officeStone) return;
      openOfficeCard(p, '转换异常：' + String((e && e.message) || e));
    });
  }
  // 兜底卡片（转不动时才用）：说清是什么格式、为什么看不了、下一步点哪儿
  function openOfficeCard(p, why) {
    clearBody();
    const wrap = el('div', 'view-doc');
    const e = extOf(p);
    wrap.appendChild(el('pre', 'view-doc-pre',
      '这种格式（.' + e + '）没法内嵌预览。\n\n'
      + (why ? '原因：' + why + '\n\n' : '')
      + '三种做法：\n'
      + '  · 点工具栏「🖥 系统打开」—— 用 Word / WPS / Office 打开它（最常用）\n'
      + '  · 先在 Office 里「另存为 PDF」，PDF 能在预览面板里直接看\n'
      + '  · 只是要看/改文字：把内容贴给我，我在 AI 面板里处理'));
    wrap.appendChild(el('div', 'view-preset-cap', '文件'));
    wrap.appendChild(el('pre', 'view-preset-prompt', String(p)));
    bodyBox.appendChild(wrap); inner = wrap;
    remember(p);
    paint();
  }
  // ---- 两类"没有文件"的只读预览（画布上双击「固定流程预设」摊到这儿的东西）----
  // 共同点：都不读盘、不能改、**不写 last（remember）** —— 它们不是"上次看的文件"，
  //   写了的话下次开面板会试图按路径打开一个空路径。要改内容 = 回画布右键那个节点。
  // ① 只读文档（预览形式 = 文字说明）：把步骤 + 指令模板整段摊出来。
  //    为什么不用 readonly 的 textarea：那看着像"能改但点不动"，反而让人反复试；pre 一眼就是"看的"。
  function openDoc(o) {
    cur = {
      kind: 'text', path: '', url: '', title: String(o.title || ''), dirty: false, size: 0, mtime: 0,
      doc: true, note: String(o.note || '只读预览（要改就回画布右键那个节点 → ✎ 编辑节点）')
    };
    clearBody();
    const wrap = el('div', 'view-doc');
    // 用 pre 而不是普通 div：步骤/指令里的换行、缩进都是内容的一部分，不能被 HTML 折叠掉
    wrap.appendChild(el('pre', 'view-doc-pre', String(o.text == null ? '' : o.text)));
    bodyBox.appendChild(wrap); inner = wrap;
    paint();
  }
  // ② 流程图小图（预览形式 = 流程图小图）：小方块 + 箭头，**纯 HTML/CSS 的静态示意图**。
  //    ⚠ 这里是预览，不是可编辑画布 ⚠ —— 不拖、不连、不存盘。为什么不复用画布那套 DOM/SVG 内核：
  //    那套是编辑器（几十个事件 + 缩放 + 平移 + localStorage），为了画几个方块引进来，
  //    既拖慢预览面板，又会让人以为"这儿能连线"（不能，改法只有一个：右键画布上那个节点）。
  function openPresetMini(o) {
    const steps = (Array.isArray(o.steps) ? o.steps : []).map(s => String(s == null ? '' : s).trim()).filter(s => !!s);
    cur = {
      kind: 'preset', path: '', url: '', title: String(o.title || ''), dirty: false, size: 0, mtime: 0,
      doc: true, note: '固定流程预设 · ' + steps.length + ' 步（只读的示意图 —— 要改步骤就右键画布上那个节点）'
    };
    clearBody();
    const wrap = el('div', 'view-preset');
    if (!steps.length) wrap.appendChild(el('div', 'view-preset-empty', '这个预设还没写步骤（右键画布上那个节点 → ✎ 编辑节点，或在内置模板里挑一个）'));
    steps.forEach((s, i) => {
      const bx = el('div', 'view-preset-step');
      bx.appendChild(el('span', 'view-preset-no', String(i + 1)));
      bx.appendChild(el('span', 'view-preset-txt', s));
      wrap.appendChild(bx);
      if (i < steps.length - 1) {
        const ar = el('div', 'view-preset-arrow', '↓');
        ar.title = '下一步';
        wrap.appendChild(ar);
      }
    });
    const prompt = String(o.prompt || '').trim();
    if (prompt) {
      wrap.appendChild(el('div', 'view-preset-cap', '指令模板'));
      wrap.appendChild(el('pre', 'view-preset-prompt', prompt));
    }
    wrap.appendChild(el('div', 'view-preset-tip', '⚠ 这里是预览、不是可编辑画布 —— 要改步骤或指令，右键画布上那个节点 → ✎ 编辑节点'));
    bodyBox.appendChild(wrap); inner = wrap;
    paint();
  }

  // ★2026-09-26★ 项目文件夹（画布上双击「项目文件夹」节点）= 在预览面板里**摊开这个文件夹**：
  //   图片、视频直接给缩略图（视频用 <video preload="metadata"> 出首帧），双击任意一项 = 在**这个面板里**
  //   看/播（图片大图、视频/音频带播放条、文本可改可存）；顶部两个按钮：⟳ 刷新、📂 用资源管理器打开。
  //   列目录借宿主现成的 `app.oa.filesLocal`（= `oa:files:local`，本来是给 OA 用的，其实是通用的本地列目录，
  //   **不用新 IPC、不用重启 GUI**）。找不到预览面板时画布那边会退回"直接用资源管理器打开"。
  // ★2026-09-26★ 目录视图的小样式：**就地注入一段 <style>**（不去动 styles.css —— 那份不一定跟着热重载，
  //   而这里注入的只作用于 .kun-dir-* 这几个类名；幂等：已经插过就不重复插）。
  function ensureDirCss() {
    // ★2026-09-27 用户反馈：「文件夹预览里面的 md 文件显示太差了，可以显示文件名和图标」★
    //   原来是"缩略图区里放一个 📄 emoji + 下面一行窄窄的文件名"，实际看着就是**一张几乎全黑的空卡片**。
    //   现在：非图片/视频的文件（md/txt/json/srt…）走 `.plain` 卡片 —— **扩展名徽标当图标 + 文件名占两行**。
    //   ⚠ 必须带版本判据：老写法只有 `if (已存在) return`，改了 CSS 也不生效（同 ensureRunCss 那条经验）。
    // ★2026-09-27 v3 ★ 「卡片被压成 21~50px 横条」那条 bug 的修复就在下面这几条规则里（根因与量到的数字
    //   写在 .kun-dir-grid 那段注释里）。**版本号必须跟着改**（v2-filecards → v3-rows-fixed），
    //   否则老的 <style> 已经在文档里、`data-ver` 一样就直接 return，改了的 CSS 一条都不生效 —— 这条经验踩过两次。
    const VER = 'v4-grid-scroll';
    const old = document.getElementById('kun-view-dir-css');
    if (old && old.getAttribute('data-ver') === VER) return;
    if (old && old.parentNode) old.parentNode.removeChild(old);
    const st = document.createElement('style');
    st.id = 'kun-view-dir-css';
    st.setAttribute('data-ver', VER);
    st.textContent = [
      '.kun-dir-bar{display:flex;align-items:center;gap:8px;padding:7px 9px;border-bottom:1px solid var(--border);}',
      '.kun-dir-path{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--mono);font-size:11px;color:var(--text-dim);}',
      '.kun-dir-btn{display:inline-flex;align-items:center;gap:5px;padding:4px 11px;border-radius:var(--r-sm, 7px);cursor:pointer;font:inherit;font-size:11.5px;line-height:1.5;color:var(--text);background:rgba(255,255,255,.05);border:1px solid var(--border);transition:background .14s ease,border-color .14s ease,transform .1s ease;}',
      '.kun-dir-btn:hover{background:rgba(255,255,255,.11);border-color:var(--accent);}',
      '.kun-dir-btn:active{transform:translateY(1px);}',
      // ★2026-09-27 修「卡片被压成横条」★（用户截图：预览面板摊开项目文件夹，26 张卡每张只剩 ~21~50px 高的
      //   一条压扁/裁切的图片，文件名和大小全看不见）。
      //   根因：`.kun-dir-grid` 是 `flex:1` + `min-height:0` 的 flex item，而预览面板只占 2×2 格
      //   （scenarios\video-workflow.json 的 vw-view = col1,row4,w2,h2；主窗口 1558×913 ⇒ 面板体 ≈770×314
      //   ⇒ 网格只剩 ≈218px 高），grid 内容却要 ≈1008px ⇒ flex 把网格**压到内容高度以下**，
      //   grid-auto-rows 默认 auto 的行一起被压成 20.5px（真浏览器量到：卡 21px、行 20.5312px、
      //   而 .kun-dir-thumb 的 computed height 仍是 118px ⇒ 缩略图整个溢出卡片，
      //   被 `.kun-dir-card{overflow:hidden}` 裁掉下半 ⇒ 只剩一条图片横条，名字/大小全被吃掉）。
      //   修法（打不烂的写法）：① 网格**不再参与收缩**（flex:none）+ 行高不压缩（grid-auto-rows:max-content）
      //     ⇒ 网格永远按内容排满，装不下就自己滚动（wrap 有 min-height:0，滚动条落在网格内部）；
      //   ② 卡片一律 flex 列布局 + min-height:0，缩略图 flex:none 不被压；
      //   ③ JS 里再给 thumb/img/video/name/meta 写**内联兜底尺寸**（见 openDir），样式被别处覆盖也塌不了。
      // ★2026-09-27 再修（用户反馈"预览不全"）★：上一版写成 `flex:none`（不参与收缩）⇒ 网格按**内容高度**撑到 1000+px，
      //   超出面板的部分被裁掉、**下面那些项够不到**。正解 = **允许收缩到面板高度 + 内部滚动**（`flex:1 1 auto` + `min-height:0` + `overflow:auto`），
      //   同时保留 `grid-auto-rows:max-content` —— 那才是最初"卡片被压成横条"的真根因（行高被压扁）。
      '.kun-dir-grid{flex:1 1 auto;min-height:0;overflow:auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));grid-auto-rows:max-content;gap:9px;padding:10px;align-content:start;}',
      '.kun-dir-card{display:flex;flex-direction:column;min-height:0;border:1px solid var(--border);border-radius:var(--r-md, 9px);overflow:hidden;cursor:pointer;background:var(--bg-panel);transition:border-color .14s ease,box-shadow .14s ease,transform .1s ease;}',
      '.kun-dir-card:hover{border-color:var(--accent);box-shadow:0 4px 14px rgba(0,0,0,.35);transform:translateY(-1px);}',
      '.kun-dir-thumb{height:118px;flex:none;display:flex;align-items:center;justify-content:center;background:#0d1424;font-size:34px;overflow:hidden;}',
      // ★媒体缩略图按**原始比例**铺满（object-fit:contain）——不加这条 <video> 会被拉变形/裁掉★（2026-09-27 用户："合适比例显示不要压缩"）
      '.kun-dir-thumb>img,.kun-dir-thumb>video{display:block;width:100%;height:100%;object-fit:contain;background:#0a1120;}',
      // 文件名/尺寸行：flex:none + 最多两行（媒体卡与徽标卡**同一条规则**，不再分叉；长文件名换行不裁字）
      '.kun-dir-name{flex:none;padding:6px 8px 2px;font-size:11px;line-height:1.35;color:var(--text);'
        + 'white-space:normal;word-break:break-all;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;}',
      '.kun-dir-meta{flex:none;padding:0 8px 7px;font-size:10px;color:var(--text-dim);font-family:var(--mono);white-space:nowrap;}',
      '.kun-dir-empty{grid-column:1/-1;padding:22px 10px;text-align:center;color:var(--text-dim);font-size:12px;}',
      // ---- 非媒体文件（md/txt/json/srt/csv…）：不用 emoji 兜底，直接"扩展名徽标 + 两行文件名" ----
      '.kun-dir-card.plain .kun-dir-thumb{height:auto;min-height:66px;background:transparent;padding:13px 8px 4px;font-size:0;}',
      '.kun-dir-ext{display:inline-flex;align-items:center;justify-content:center;min-width:46px;padding:7px 12px;border-radius:var(--r-md, 9px);'
        + 'font-family:var(--mono);font-size:14px;font-weight:700;letter-spacing:.6px;text-transform:uppercase;'
        + 'color:var(--site-accent);background:color-mix(in srgb, var(--site-accent) 13%, transparent);border:1px solid color-mix(in srgb, var(--site-accent) 34%, transparent);}',
      // 文件夹也用徽标（emoji 在不同机器上不一定有）
      '.kun-dir-card.dir .kun-dir-thumb{height:auto;min-height:66px;background:transparent;font-size:0;padding:13px 8px 4px;}',
      '.kun-dir-badge{display:inline-flex;align-items:center;justify-content:center;min-width:46px;padding:7px 12px;border-radius:var(--r-md, 9px);'
        + 'font-size:17px;color:var(--warn);background:color-mix(in srgb, var(--warn) 14%, transparent);border:1px solid color-mix(in srgb, var(--warn) 36%, transparent);}',
    ].join('\n');
    (document.head || document.body).appendChild(st);
  }
  async function openDir(p) {
    // ⚠ 先把整个 body 清干净：`clearBody()` 只删 `inner` 那**一个**节点，而这个视图有"工具条 + 网格"两块 ⇒
    //   只清 inner 会留下旧工具条（实测：双击两次 ⇒ 两根工具条叠着、卡片还被后来的空状态顶掉 ✗）。
    while (bodyBox.firstChild) bodyBox.removeChild(bodyBox.firstChild);
    inner = null;
    ensureDirCss();
    const K = (window.app && window.app.oa) || null;
    // 工具条 + 网格**包在一个 wrap 里**，wrap 就是 inner ⇒ 以后任何 clearBody() 都能一次清掉整块
    const wrap = el('div', 'view-dirwrap');
    wrap.style.cssText = 'flex:1;min-width:0;display:flex;flex-direction:column;';
    bodyBox.appendChild(wrap); inner = wrap;
    const bar = el('div', 'kun-dir-bar');
    const t = el('div', 'kun-dir-path', p);
    t.title = p;
    const bRef = el('button', 'kun-dir-btn', '⟳ 刷新');
    const bOpen = el('button', 'kun-dir-btn', '📂 用资源管理器打开');
    bar.appendChild(t); bar.appendChild(bRef); bar.appendChild(bOpen);
    wrap.appendChild(bar);
    const grid = el('div', 'kun-dir-grid');
    wrap.appendChild(grid);
    // ★2026-09-27 用户要求：「合适比例显示不要压缩，加个滚轮」★
    //   Ctrl/⌘ + 滚轮 = 调缩略图大小（72~320px，同时改卡片宽度）；**普通滚轮照旧滚动列表**（不抢滚动）。
    //   只作用在媒体卡（图片/视频）上；.plain/.dir 那种徽标卡高度自适应，别被内联高度压住。
    let thumbH = 118;
    const applyThumbSize = () => {
      const h = Math.round(thumbH);
      grid.style.gridTemplateColumns = 'repeat(auto-fill,minmax(' + Math.round(thumbH * 1.27) + 'px,1fr))';
      grid.querySelectorAll('.kun-dir-card:not(.plain):not(.dir) .kun-dir-thumb').forEach((x) => {
        // ⚠ 三个一起写：只写 height 的话，别的规则里的 flex-shrink / max-height 还是能把它压扁
        //   （2026-09-27 那条"卡片压成横条"的 bug 就是被 flex 压的）⇒ height + min/max 全部钉死。
        x.style.height = h + 'px';
        x.style.minHeight = h + 'px';
        x.style.maxHeight = h + 'px';
        x.style.flex = '0 0 auto';
      });
    };
    grid.addEventListener('wheel', (ev) => {
      if (!ev.ctrlKey && !ev.metaKey) return;                 // 普通滚轮 = 正常滚动
      ev.preventDefault();
      thumbH = Math.max(72, Math.min(320, thumbH * (ev.deltaY < 0 ? 1.12 : 0.9)));
      applyThumbSize();
      say('缩略图 ' + Math.round(thumbH) + 'px（Ctrl+滚轮 继续调；普通滚轮 = 滚动列表）', '', 1600);
    }, { passive: false });
    bRef.addEventListener('click', () => openDir(p));
    bOpen.addEventListener('click', () => { const A2 = window.app && window.app.app; if (A2 && A2.openPath) A2.openPath(p); else say('没有宿主打开能力', 'warn'); });
    if (!K || !K.filesLocal) {
      grid.appendChild(el('div', 'view-empty-s', '宿主没有列目录的能力（app.oa.filesLocal）—— 这台 GUI 版本旧了'));
      paint(); return;
    }
    const r = await K.filesLocal(p);
    if (disposed) return;
    if (!r || !r.ok) { grid.appendChild(el('div', 'view-empty-s', '读不了这个文件夹：' + ((r && r.err) || p))); paint(); return; }
    const rows = (r.rows || []).filter(x => !/^\./.test(x.name));
    if (!rows.length) { grid.appendChild(el('div', 'view-empty-s', '这个文件夹还是空的 —— 产物生成后会出现在这儿')); paint(); return; }
    const IMG = /\.(png|jpe?g|webp|gif|bmp)$/i, VID = /\.(mp4|mov|mkv|webm|avi|m4v)$/i, AUD = /\.(mp3|wav|m4a|flac|aac)$/i;
    const fmtSize = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : (n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' B');
    let nMedia = 0;
    // ★内联兜底尺寸（2026-09-27 修"卡片压成横条"那条 bug 的第二道防线）★
    //   为什么非要写内联：这次的根因是**容器被 flex 压缩**导致卡片只剩 21px，将来任何一条别的规则
    //   （新加的 .flow-node* 段、全局 img/div 规则、主题覆盖…）都可能再把它压一次。
    //   把每张卡的**骨架尺寸直接钉在元素 style 上**，样式表被谁盖了都塌不了：
    //     thumb 高（媒体卡）/ min-height（徽标卡）、img/video 充满且 contain、name 两行、meta 一行。
    const THUMB_FALLBACK = 'flex:0 0 auto;height:' + Math.round(thumbH) + 'px;min-height:' + Math.round(thumbH) + 'px;'
      + 'display:flex;align-items:center;justify-content:center;overflow:hidden;';
    const MEDIA_FALLBACK = 'display:block;width:100%;height:100%;max-width:100%;max-height:100%;object-fit:contain;flex:0 0 auto;';
    const BADGE_FALLBACK = 'flex:0 0 auto;height:auto;min-height:66px;display:flex;align-items:center;justify-content:center;overflow:hidden;';
    const NAME_FALLBACK = 'flex:0 0 auto;min-height:15px;padding:6px 8px 2px;font-size:11px;line-height:1.35;overflow:hidden;'
      + 'display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;word-break:break-all;';
    const META_FALLBACK = 'flex:0 0 auto;padding:0 8px 7px;font-size:10px;line-height:1.3;white-space:nowrap;overflow:hidden;';
    rows.forEach(it => {
      const full = p.replace(/[\\/]+$/, '') + '\\' + it.name;
      const card = el('div', 'kun-dir-card');
      card.title = it.name + (it.isDir ? '\n双击进入这个子文件夹' : (IMG.test(it.name) ? '\n双击看大图' : ((VID.test(it.name) || AUD.test(it.name)) ? '\n双击播放' : '\n双击打开')));
      const thumb = el('div', 'kun-dir-thumb');
      // ★非图片/视频：给"扩展名徽标 + 两行文件名"的卡片（不再靠 emoji 兜底 —— 用户反馈那些 md 看着就是一张空卡）★
      const extOf = (n) => { const m = /\.([A-Za-z0-9]{1,5})$/.exec(n || ''); return m ? m[1].toLowerCase() : '文件'; };
      const isBadge = it.isDir || (!IMG.test(it.name) && !VID.test(it.name));
      thumb.style.cssText = isBadge
        ? (BADGE_FALLBACK + 'background:transparent;font-size:0;padding:13px 8px 4px;')
        : THUMB_FALLBACK;
      if (it.isDir) { card.classList.add('dir'); const b = el('span', 'kun-dir-badge', '📁'); b.textContent = '📁'; thumb.appendChild(b); }
      else if (IMG.test(it.name)) { const im = el('img', ''); im.src = fileUrl(full); im.loading = 'lazy'; im.style.cssText = MEDIA_FALLBACK; thumb.appendChild(im); nMedia++; }
      else if (VID.test(it.name)) { const vd = document.createElement('video'); vd.src = fileUrl(full); vd.preload = 'metadata'; vd.muted = true; vd.style.cssText = MEDIA_FALLBACK; thumb.appendChild(vd); nMedia++; }
      else if (AUD.test(it.name)) { card.classList.add('plain'); const b = el('span', 'kun-dir-ext', '♪ ' + extOf(it.name)); thumb.appendChild(b); }
      else { card.classList.add('plain'); const b = el('span', 'kun-dir-ext', extOf(it.name)); thumb.appendChild(b); }
      card.appendChild(thumb);
      const nm = el('div', 'kun-dir-name', it.name);
      nm.title = it.name; nm.style.cssText = NAME_FALLBACK;
      const mt = el('div', 'kun-dir-meta', it.isDir ? '文件夹' : fmtSize(it.size || 0));
      mt.style.cssText = META_FALLBACK;
      card.appendChild(nm); card.appendChild(mt);
      card.addEventListener('dblclick', () => { if (it.isDir) open({ kind: 'dir', path: full, title: it.name }); else open({ path: full, title: it.name }); });
      grid.appendChild(card);
    });
    applyThumbSize();          // 卡片都建好了，先按当前缩略图尺寸排一次（Ctrl+滚轮 就在这个基础上调）
    remember(p);
    say(rows.length + ' 项' + (nMedia ? '（' + nMedia + ' 个图片/视频）' : '') + ' · 双击就在这个面板里看/播');
    paint();
  }
  async function open(opt) {
    const o = opt || {};
    const p = String(o.path || '').trim();
    const url = String(o.url || '').trim();
    // 合并编辑器里有没保存的冲突处理结果：走之前必须问一句（冲突现场丢了就得重做）
    if (cur.kind === 'merge' && cur.dirty && !o.__force) {
      const ok = window.__wbConfirm
        ? await window.__wbConfirm({
          kind: 'warn', icon: 'warn', title: '冲突还没保存',
          message: '编辑器里的改动还没写回文件，离开就丢了。', okText: '照样离开', cancelText: '留下继续改'
        })
        : true;
      if (!ok) return;
    }
    await flushDirty();                                   // 切走之前先把没存的手改存了（防丢）
    // 面板已经重建掉了还收到 show()：别静默返回，日志里留一条，别人查「点了没反应」才有线索
    if (disposed) { wbWarn('预览面板已销毁却仍在收 show()：pid=' + pid + ' path=' + p, 'view.disposed'); return; }
    const kind = o.kind || (p ? pickKind(p) : 'web');
    // 画布上两类"没有文件"的东西走这两条支线（**必须排在 !p && !url 那道判空前面**，
    // 否则它们没有路径，会直接被当成"空预览"清屏 —— 用户点了个预设却什么都没发生）
    if (kind === 'preset') return openPresetMini(o);
    if (kind === 'text' && !p && !url) return openDoc(o);
    if (!p && !url) { showEmpty(); return; }
    cur = {
      kind: kind, path: p, url: url, title: String(o.title || ''), dirty: false, size: 0, mtime: 0,
      // 两栏 diff / 合并编辑器都是"按 payload 重新取数据"的临时视图，别记进「上次看的是谁」
      noRemember: !!o.noRemember || kind === 'diff2' || kind === 'merge',
      payload: o.payload || null
    };
    paint();
    if (kind === 'text') return openText(p, o);
    if (kind === 'diff') return openDiffText(p);          // git diff：只读着色（见 openDiffText 上方说明）
    if (kind === 'diff2') return openDiff2(p, o);         // 两栏 diff：历史详情 / 与工作区比较
    if (kind === 'merge') return openMerge(p, o);         // 冲突合并编辑器：本地 / 远程对照 + 结果可改
    if (kind === 'image') return openImage(p);
    if (kind === 'video' || kind === 'audio') return openMedia(p, kind);
    if (kind === 'dir') return openDir(p);                       // ★项目文件夹：摊开列出里面的东西（图片/视频带缩略图）
    if (kind === 'web') return openWeb(url || fileUrl(p));
    if (kind === 'pdf') return openPdf(p);                       // PDF：内核自带阅读器
    if (kind === 'office') return openOffice(p);                 // Office/WPS：先转 PDF 再内嵌显示（★2026-10-13）
    if (kind === 'opaque') return openOpaque(p);                 // 压缩包/安装包/二进制：提示卡 + 系统打开（★2026-10-13）
    showEmpty();
  }

  B.save.addEventListener('click', () => saveText());
  B.find.addEventListener('click', () => openFind());
  B.mode.addEventListener('click', () => {
    if (!taEl) return;
    applyTextMode(cur.mode === 'hl' ? 'edit' : 'hl');
  });
  B.reread.addEventListener('click', () => {
    if (cur.kind === 'dir') { open({ kind: 'dir', path: cur.path, title: cur.title }); return; }   // 目录要按 dir 重开，否则会被当成文本
    // diff / diff2 / merge 都是"按 payload 现取"的视图：重读要带着同一个 kind 和 payload 回去，
    //   否则会被 pickKind 当成普通文本打开（冲突标记、补丁原文全糊一片）
    if (cur.path) {
      const keep = (cur.kind === 'diff' || cur.kind === 'diff2' || cur.kind === 'merge') ? cur.kind : undefined;
      open({ path: cur.path, title: cur.title, kind: keep, payload: cur.payload, noRemember: cur.noRemember, __force: true });
    }
  });
  B.sysopen.addEventListener('click', () => {
    const t = cur.path || cur.url;
    if (!t) return;
    if (A && A.openPath) A.openPath(t); else say('没有宿主能力，打不开', 'warn');
  });
  B.reveal.addEventListener('click', () => { if (cur.path && A && A.revealPath) A.revealPath(cur.path); })
  // 2026-10-18（vw-ai 派单）：复制当前文件完整路径。web/url 态没有磁盘路径 ⇒ 退回复制 URL。
  //   两条兜底照本文件既有写法：navigator.clipboard 优先（真 GUI 聚焦时最稳），失败退 textarea+execCommand。
  const viewCopyText = (txt) => {
    try {
      const ta = document.createElement('textarea');
      ta.value = txt;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, ta.value.length);
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return !!ok;
    } catch (e) { return false; }
  };
  B.copypath.addEventListener('click', () => {
    const txt = String(cur.path || cur.url || '').trim();
    if (!txt) { say('还没打开文件，没路径可复制', 'warn'); return; }
    const ok = () => say('✓ 已复制：' + txt);
    const fb = () => { if (viewCopyText(txt)) ok(); else say('复制失败（窗口可能没聚焦）· 路径：' + txt, 'warn'); };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(txt).then(ok, fb); return; }
    } catch (e) { wbWarn(e) }
    fb();
  });;
  B.close.addEventListener('click', () => showEmpty());
  B.src.addEventListener('click', () => { cur.kind = 'text'; paint(); openText(cur.path, { edit: true }); });
  B.preview.addEventListener('click', async () => {
    const p = cur.path;
    await flushDirty();
    if (disposed) return;
    cur.kind = 'web'; cur.dirty = false; paint();
    openWeb(fileUrl(p));
  });

  // 文件内查找：事件只挂在本面板的 bodyBox 上，别的面板 / 全局搜索的 Ctrl+Shift+F 不受影响。
  bodyBox.tabIndex = 0;
  bodyBox.addEventListener('keydown', onFindKey, true);

  const api = {
    pid: pid,
    current: () => ({ kind: cur.kind, path: cur.path, url: cur.url, title: cur.title, dirty: !!cur.dirty }),
    // 面板还活着没：别的面板（git「看改动 diff」/ 文件面板的预览）往里塞内容前先问一句。
    //   面板重建时旧实例的登记项会被删掉，但别处拿到的旧引用还在 —— 往已销毁的实例里 show() 等于石沉大海，
    //   用户看到的就是「点了没反应」（2026-11-19 宿主反馈）。
    alive: () => !disposed,
    show: (o) => open(o || {}),
    clear: () => showEmpty()
  };
  window.__kunViews = window.__kunViews || {};
  window.__kunViews[pid] = api;

  // 开场：先按上次看的文件恢复（有才开），否则空状态
  let last = '';
  try { last = localStorage.getItem(storeKey) || ''; } catch (e) { last = ''; }
  if (last) open({ path: last });
  else showEmpty();

  return () => {
    disposed = true;
    readSeq++;
    // 面板被销毁（切场景 / ⟳）前抢存一次手改 —— 不能让用户的心血随面板一起没
    if (cur.dirty && cur.kind === 'text' && cur.path && taEl && F && F.write) {
      const p = cur.path;
      try { Promise.resolve(F.write(p, editorText())).then((r) => { if (r && r.ok) notifySaved(p); }).catch((e) => { wbWarn(e) }); } catch (e) { wbWarn(e) }
    }
    if (flashTimer) clearTimeout(flashTimer);
    if (window.__kunViews && window.__kunViews[pid] === api) delete window.__kunViews[pid];
    clearBody();
  };
};
