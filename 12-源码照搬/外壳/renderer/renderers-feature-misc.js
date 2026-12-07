// 渲染分区 · feature-misc（2026-12-07 · 超线拆分）
//
// 本组面板：rail · search
// 从 renderers-feature.js 按面板边界整段切出：只为把单文件压到 1500 行红线以内，块内实现一行未改。
//
// ⚠ 本文件**不声明** var renderers = {}（那是 renderers.js 的活），只往上面挂 type；
// ⚠ 顶层声明一律 function，不用 const/let —— ⟳ 会带时间戳重复加载本文件，重复声明会直接报错；
// ⚠ 加载顺序：renderers.js 在前（建对象 + 共享 helper），本文件在后（挂 type）。
//
/* global el, renderers, wbWarn */
renderers.rail = (body, meta) => {
  body.classList.add('code-rail');
  // showLabel=true：按钮变成「图标 + 一行小字」的竖排条（场景设置工具条用这种）；
  // 不写就是程序开发那种 30×30 只有图标的窄条。
  const withLabel = !!meta.showLabel;
  if (withLabel) body.classList.add('has-label');
  // 「能力」按钮永远排在工具条最后一枚（2026-11-30 用户定）：新增按钮一律插在它前面。
  // 不靠 json 里恰好写对顺序 —— 渲染时把 scene-abil:* 的项统一挪到最后（其余项保持原序，多枚能力也一起后移）。
  const allItems = Array.isArray(meta.items) ? meta.items.slice() : [];
  const isAbil = function (it) { return /^scene-abil:/.test(String((it && it.open) || '')); };
  const items = allItems.filter(function (it) { return !isAbil(it); }).concat(allItems.filter(isAbil));
  const rows = [];
  const apiOf = (id) => {
    try { return (window.__kunDrawers || {})[id] || null; } catch (e) { return null; }
  };
  const anySwapOpen = () => items.some(function (it) {
    if (it.kind !== 'drawer') return false;
    const api = apiOf(it.target);
    return !!(api && api.swap === true && typeof api.isOpen === 'function' && api.isOpen());
  });
  const paint = () => {
    rows.forEach(function (r) {
      let on = false;
      if (r.it.kind === 'drawer') {
        const api = apiOf(r.it.target);
        on = !!(api && typeof api.isOpen === 'function' && api.isOpen());
      } else if (r.it.kind === 'base') {
        on = !anySwapOpen();
      }
      r.btn.classList.toggle('is-on', on);
      r.btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  };
  items.forEach(function (it) {
    const btn = el('button', 'code-rail-btn');
    btn.type = 'button';
    if (withLabel && it.label) btn.classList.add('with-label');
    const label = it.title || it.label || String(it.target || '');
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.setAttribute('aria-pressed', 'false');
    // 图标只从本地 Lucide 图标库取（renderer\assets\icons\*.svg，见 scripts\icon-library.mjs）；
    // 没有图库时退回文字，至少不出现空白按钮（正常壳里 scene-icons.js 一定先加载）。
    const lib = window.WB_SCENE_ICONS;
    if (it.icon && lib && typeof lib.dir === 'string') {
      const img = el('img', 'code-rail-ic');
      img.src = lib.dir + String(it.icon) + '.svg';
      img.alt = '';
      img.width = 20;
      img.height = 20;
      img.draggable = false;
      // 图标名不在库里时 <img> 会加载失败 —— 退回首字，别留一个空白按钮
      img.addEventListener('error', function () {
        try { img.remove(); } catch (e) { wbWarn(e); }
        if (!btn.querySelector('.code-rail-fallback')) {
          btn.insertBefore(el('span', 'code-rail-fallback', (it.label || '?').slice(0, 1)), btn.firstChild);
        }
      });
      btn.appendChild(img);
    } else {
      btn.appendChild(el('span', 'code-rail-fallback', (it.label || '?').slice(0, 1)));
    }
    if (withLabel && it.label) btn.appendChild(el('span', 'code-rail-label', it.label));
    btn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      if (it.kind === 'drawer') {
        const api = apiOf(it.target);
        if (api && typeof api.toggle === 'function') api.toggle();
        else if (api && typeof api.open === 'function') api.open();
      } else if (it.kind === 'base') {
        const api = it.close ? apiOf(it.close) : null;
        if (api && typeof api.close === 'function') api.close();
      } else if (it.kind === 'call') {
        // 工具栏直接调一个弹窗：open 写 window 函数名，或 scene-cfg:<场景>[:<项>] 路由
        const fn = window.__cfgCall ? window.__cfgCall(it.open) : null;
        if (typeof fn === 'function') {
          try { Promise.resolve(fn()).catch(function (e) { wbWarn(e); }); }
          catch (e) { wbWarn(e); }
        }
      }
      paint();
    });
    body.appendChild(btn);
    rows.push({ it: it, btn: btn });
  });
  const onChange = function () { paint(); };
  document.addEventListener('kun-drawer-change', onChange);
  paint();
  // 命中区间自检（2026-12-03 · 宿主实报「按钮点图标中间没反应、往右一点才行」）：
  // 每个按钮内取 5×5 个点做 elementFromPoint，**只在这个按钮有点被别的东西盖住时才写一行日志**——
  // 平时零噪音，真出问题时日志会直接告诉你是谁盖的、盖在按钮的第几像素（省得靠猜）。
  try {
    const probeLog = function (m) { try { if (window.app && window.app.diagLog) window.app.diagLog(m); else console.log(m); } catch (e) { wbWarn(e, 'rail-dead-probe'); } };
    const describe = function (e) {
      if (!e) return 'null';
      return e.tagName.toLowerCase() + '.' + String(e.className || '').replace(/\s+/g, '.');
    };
    const deadPoints = function (b) {
      const r = b.getBoundingClientRect();
      const out = [];
      if (r.width < 4 || r.height < 4) return out;
      for (let ix = 1; ix <= 5; ix++) {
        for (let iy = 1; iy <= 5; iy++) {
          const x = r.left + (r.width * ix) / 6;
          const y = r.top + (r.height * iy) / 6;
          const e = document.elementFromPoint(x, y);
          if (e !== b && !(e && b.contains(e))) {
            out.push(describe(e) + '@' + Math.round(x - r.left) + ',' + Math.round(y - r.top));
          }
        }
      }
      return out;
    };
    setTimeout(function () {
      try {
        const bad = [];
        Array.prototype.forEach.call(body.querySelectorAll('.code-rail-btn'), function (b) {
          const dead = deadPoints(b);
          if (dead.length) bad.push((b.title || '?') + ' ' + dead.length + '/25 死点 ' + dead.join('|'));
        });
        const stage = body.closest('.scene-stage');
        if (stage) {
          Array.prototype.forEach.call(stage.querySelectorAll('.panel-head button, .panel-head-acts button'), function (b) {
            const dead = deadPoints(b);
            if (dead.length) {
              const p = b.closest('.panel');
              bad.push('标题栏 ' + ((p && p.id) || '?') + '/' + (b.title || b.getAttribute('aria-label') || '?') + ' ' + dead.length + '/25 死点 ' + dead.join('|'));
            }
          });
        }
        if (bad.length) probeLog('[button-dead] ' + bad.join(' || '));
      } catch (e) { wbWarn(e, 'rail-dead-probe'); }
    }, 700);
  } catch (e) { wbWarn(e, 'rail-dead-probe'); }
  return function () {
    try { document.removeEventListener('kun-drawer-change', onChange); } catch (e) { wbWarn(e); }
  };
};

renderers['search'] = (body, meta, head) => {
  body.classList.add('srch-panel');
  if (head) {
    head.classList.add('srch-head');
    // 浮层关闭按钮会挂到 .file-head-acts；这里先建好，别让 ✕ 被副标题挤到第三排
    const headActs = el('div', 'file-head-acts srch-head-acts');
    const kbd = el('span', 'srch-head-k', meta.shortcut || 'Ctrl+Shift+F');
    kbd.title = '随时按这个组合键打开搜索';
    headActs.appendChild(kbd);
    const titleEl = head.querySelector('.panel-title');
    if (titleEl) head.insertBefore(headActs, titleEl.nextSibling);
    else head.appendChild(headActs);
  }
  const F = window.app && window.app.file;
  let disposed = false;
  let root = '';
  let project = '';
  let busy = false;
  let queued = false;
  let token = 0;
  let debounceTimer = 0;
  let lastQuery = '';
  let lastCase = false;
  let manualRoot = false;   // true = 用户手选了目录（不是当前项目根）
  let pickBusy = false;

  const toast = (msg, bad) => {
    try {
      if (window.__tbsToast) window.__tbsToast(String(msg || ''), !!bad, bad ? 8000 : 3500);
    } catch (e) { wbWarn(e); }
  };

  // ---- 顶部：输入 + 搜索 + 大小写 + 范围 ----
  const top = el('div', 'srch-top');
  const row = el('div', 'srch-row');
  const input = el('input', 'srch-input');
  input.type = 'search';
  input.placeholder = '搜索项目文件内容…';
  input.setAttribute('data-drawer-autofocus', '1');
  input.setAttribute('aria-label', '全局搜索关键字');
  const searchBtn = el('button', 'file-refresh srch-go', '搜索');
  searchBtn.type = 'button';
  searchBtn.title = '在当前项目里搜索（回车同效）';
  const caseBtn = el('button', 'file-refresh srch-case', 'Aa');
  caseBtn.type = 'button';
  caseBtn.setAttribute('aria-pressed', 'false');
  caseBtn.title = '不区分大小写（点一下改为区分大小写）';
  row.appendChild(input);
  row.appendChild(searchBtn);
  row.appendChild(caseBtn);
  top.appendChild(row);
  // 搜索范围：默认当前项目根；可手动选一个具体目录（不影响项目绑定），再一键回到项目。
  const scopeRow = el('div', 'srch-scope-row');
  const scopeEl = el('div', 'srch-scope', '正在读取当前项目…');
  scopeEl.title = '当前项目根；点「选目录」可临时换一个目录';
  scopeEl.tabIndex = 0;
  scopeEl.setAttribute('role', 'button');
  const pickBtn = el('button', 'file-refresh srch-scope-btn', '选目录');
  pickBtn.type = 'button';
  pickBtn.title = '手动选一个目录作为搜索范围（只影响搜索，不改当前项目）';
  const resetBtn = el('button', 'file-refresh srch-scope-btn', '回到项目');
  resetBtn.type = 'button';
  resetBtn.title = '恢复搜索当前项目目录';
  resetBtn.style.display = 'none';
  scopeRow.appendChild(scopeEl);
  scopeRow.appendChild(pickBtn);
  scopeRow.appendChild(resetBtn);
  top.appendChild(scopeRow);
  body.appendChild(top);

  const hintEl = el('div', 'srch-hint', '输入关键字回车搜索 · Ctrl+Shift+F 可随时打开 · 双击结果在预览面板打开并定位到行');
  body.appendChild(hintEl);
  const resultsEl = el('div', 'srch-results');
  resultsEl.tabIndex = 0;
  body.appendChild(resultsEl);
  const footEl = el('div', 'srch-foot', '');
  body.appendChild(footEl);

  function updateButtons() {
    input.disabled = !root;
    searchBtn.disabled = busy || !root;
    caseBtn.disabled = busy || !root;
  }
  function setBusy(on) {
    busy = !!on;
    searchBtn.textContent = busy ? '搜索中…' : '搜索';
    input.classList.toggle('is-busy', busy);
    updateButtons();
  }
  function setFoot(res) {
    footEl.textContent = '';
    if (!res) return;
    if (!res.ok) { footEl.textContent = '搜索失败'; return; }
    const bits = [];
    if (res.truncated) bits.push('结果已截断');
    bits.push((res.filesMatched || 0) + ' 个文件 / ' + (res.matches || 0) + ' 处命中');
    bits.push(res.engine === 'git' ? 'git 索引' : '目录扫描');
    if (res.ms != null) bits.push(res.ms + ' ms');
    if (res.skippedLarge) bits.push('跳过 ' + res.skippedLarge + ' 个大文件');
    if (res.skippedBinary) bits.push('跳过 ' + res.skippedBinary + ' 个二进制');
    footEl.textContent = bits.join(' · ');
  }

  function showDefault() {
    resultsEl.innerHTML = '';
    const where = manualRoot ? '所选目录' : '当前项目';
    const box = el('div', 'srch-empty');
    box.appendChild(el('div', 'srch-empty-ic', '🔍'));
    box.appendChild(el('div', 'srch-empty-t', '搜索' + where + '的文件内容'));
    box.appendChild(el('div', 'srch-empty-s', '输入函数名 / 变量名 / 中文注释，回车开始；也可以直接双击结果跳到文件。'));
    box.appendChild(el('div', 'srch-empty-s srch-dim', 'git 仓库按 .gitignore 排除；通用跳过 node_modules / dist / 锁文件 / 二进制 / 大于 1.5 MB 的文件。'));
    resultsEl.appendChild(box);
  }
  function showNoProject() {
    resultsEl.innerHTML = '';
    const box = el('div', 'srch-empty');
    box.appendChild(el('div', 'srch-empty-ic', '📁'));
    box.appendChild(el('div', 'srch-empty-t', '还没有当前项目'));
    box.appendChild(el('div', 'srch-empty-s', '点上面的「选目录」可以直接搜任意目录；或在「AI·项目」标题栏点「项目」接入一个项目。'));
    box.appendChild(el('div', 'srch-empty-s srch-dim', '点范围条会重新读取当前项目；文件面板跟项目用的是同一个根。'));
    resultsEl.appendChild(box);
  }
  function showError(msg, extra) {
    resultsEl.innerHTML = '';
    const box = el('div', 'srch-empty');
    box.appendChild(el('div', 'srch-empty-ic', '⚠️'));
    box.appendChild(el('div', 'srch-empty-t', '搜索没完成'));
    box.appendChild(el('div', 'srch-empty-s', String(msg || '未知错误')));
    if (extra) box.appendChild(el('div', 'srch-empty-s srch-dim', extra));
    resultsEl.appendChild(box);
  }
  function showLoading(q) {
    resultsEl.innerHTML = '';
    const box = el('div', 'srch-empty');
    box.appendChild(el('div', 'srch-empty-ic', '⏳'));
    box.appendChild(el('div', 'srch-empty-t', '正在搜索「' + q + '」…'));
    box.appendChild(el('div', 'srch-empty-s srch-dim', '大仓库最多等 8 秒；结果会按文件分组列出来。'));
    resultsEl.appendChild(box);
  }

  function dirOf(rel) {
    const s = String(rel || '').replace(/\\/g, '/');
    const at = s.lastIndexOf('/');
    return at >= 0 ? s.slice(0, at) : '';
  }
  function baseName(p) {
    const s = String(p || '').replace(/\\/g, '/');
    const at = s.lastIndexOf('/');
    return at >= 0 ? s.slice(at + 1) : s;
  }
  // 结果里的文件类型标记：徽标文字 + 分类色（颜色走 --ft-* 设计令牌，浅色主题自动换深色值）。
  //   key 只决定颜色，label 尽量保留原始扩展名，避免把 .scss 全标成 CSS 之类看不出区别。
  function fileKind(name) {
    const low = String(name || '').toLowerCase();
    const base = baseName(low);
    const dot = base.lastIndexOf('.');
    const ext = dot > 0 ? base.slice(dot + 1) : '';
    const M = {
      js: ['js', 'JS', 'JavaScript'], jsx: ['js', 'JSX', 'JavaScript JSX'], mjs: ['js', 'MJS', 'JavaScript 模块'], cjs: ['js', 'CJS', 'CommonJS'],
      ts: ['ts', 'TS', 'TypeScript'], tsx: ['ts', 'TSX', 'TypeScript JSX'], mts: ['ts', 'MTS', 'TypeScript 模块'], cts: ['ts', 'CTS', 'CommonJS TypeScript'],
      vue: ['vue', 'VUE', 'Vue 组件'],
      html: ['html', 'HTML', 'HTML'], htm: ['html', 'HTM', 'HTML'], xml: ['html', 'XML', 'XML'],
      css: ['css', 'CSS', 'CSS 样式'], scss: ['css', 'SCSS', 'SCSS 样式'], sass: ['css', 'SASS', 'Sass 样式'], less: ['css', 'LESS', 'Less 样式'],
      json: ['json', 'JSON', 'JSON 数据'], jsonc: ['json', 'JSONC', 'JSON with Comments'], json5: ['json', 'JSON5', 'JSON5 数据'],
      yaml: ['config', 'YAML', 'YAML 配置'], yml: ['config', 'YML', 'YAML 配置'], toml: ['config', 'TOML', 'TOML 配置'],
      ini: ['config', 'INI', 'INI 配置'], env: ['config', 'ENV', '环境变量文件'], conf: ['config', 'CONF', '配置文件'],
      cfg: ['config', 'CFG', '配置文件'], properties: ['config', 'PROP', 'Properties 配置'],
      md: ['doc', 'MD', 'Markdown 文档'], markdown: ['doc', 'MD', 'Markdown 文档'], mdx: ['doc', 'MDX', 'MDX 文档'],
      txt: ['doc', 'TXT', '纯文本'], log: ['doc', 'LOG', '日志'], pdf: ['doc', 'PDF', 'PDF 文档'],
      doc: ['doc', 'DOC', 'Word 文档'], docx: ['doc', 'DOCX', 'Word 文档'],
      csv: ['doc', 'CSV', 'CSV 表格'], xls: ['doc', 'XLS', 'Excel 表格'], xlsx: ['doc', 'XLSX', 'Excel 表格'],
      ppt: ['doc', 'PPT', 'PowerPoint'], pptx: ['doc', 'PPTX', 'PowerPoint'],
      py: ['py', 'PY', 'Python'],
      java: ['backend', 'JAVA', 'Java'], kt: ['backend', 'KT', 'Kotlin'], kts: ['backend', 'KTS', 'Kotlin 脚本'],
      go: ['backend', 'GO', 'Go'], rs: ['backend', 'RS', 'Rust'],
      c: ['backend', 'C', 'C 语言'], cc: ['backend', 'CC', 'C++'], cpp: ['backend', 'CPP', 'C++'], cxx: ['backend', 'CXX', 'C++'],
      h: ['backend', 'H', 'C/C++ 头文件'], hpp: ['backend', 'HPP', 'C++ 头文件'], cs: ['backend', 'CS', 'C#'],
      rb: ['backend', 'RB', 'Ruby'], php: ['backend', 'PHP', 'PHP'], swift: ['backend', 'SWIFT', 'Swift'], dart: ['backend', 'DART', 'Dart'],
      sql: ['sql', 'SQL', 'SQL'],
      sh: ['shell', 'SH', 'Shell 脚本'], bash: ['shell', 'BASH', 'Bash 脚本'], zsh: ['shell', 'ZSH', 'Zsh 脚本'],
      ps1: ['shell', 'PS1', 'PowerShell 脚本'], bat: ['shell', 'BAT', '批处理脚本'], cmd: ['shell', 'CMD', '批处理脚本'],
      png: ['media', 'PNG', 'PNG 图片'], jpg: ['media', 'JPG', 'JPEG 图片'], jpeg: ['media', 'JPG', 'JPEG 图片'], gif: ['media', 'GIF', 'GIF 图片'],
      webp: ['media', 'WEBP', 'WebP 图片'], bmp: ['media', 'BMP', 'BMP 图片'], ico: ['media', 'ICO', '图标'], svg: ['media', 'SVG', 'SVG 矢量图'],
      mp4: ['media', 'MP4', '视频'], mov: ['media', 'MOV', '视频'], mkv: ['media', 'MKV', '视频'], webm: ['media', 'WEBM', '视频'],
      avi: ['media', 'AVI', '视频'], flv: ['media', 'FLV', '视频'], wmv: ['media', 'WMV', '视频'], mpeg: ['media', 'MPEG', '视频'],
      mpg: ['media', 'MPG', '视频'], m4v: ['media', 'M4V', '视频'],
      zip: ['other', 'ZIP', '压缩包'], rar: ['other', 'RAR', '压缩包'], '7z': ['other', '7Z', '压缩包'],
      tar: ['other', 'TAR', '归档包'], gz: ['other', 'GZ', '压缩包'], lock: ['other', 'LOCK', '锁文件']
    };
    if (base === 'dockerfile' || base.indexOf('dockerfile.') === 0) return { key: 'config', label: 'DOCK', title: 'Dockerfile 配置' };
    if (base === 'makefile') return { key: 'config', label: 'MAKE', title: 'Makefile' };
    if (base === '.gitignore' || base === '.gitattributes') return { key: 'config', label: 'GIT', title: 'Git 配置' };
    const hit = M[ext];
    if (hit) return { key: hit[0], label: hit[1], title: hit[2] };
    if (ext) {
      const label = ext.length > 5 ? ext.slice(0, 5) : ext;
      return { key: 'other', label: label.toUpperCase(), title: label.toUpperCase() + ' 文件' };
    }
    return { key: 'other', label: 'FILE', title: '无扩展名文件' };
  }
  function paintText(node, text, query, caseSensitive) {
    node.textContent = '';
    const raw = String(text == null ? '' : text);
    const q = String(query || '');
    if (!q) { node.textContent = raw; return; }
    const hay = caseSensitive ? raw : raw.toLowerCase();
    const needle = caseSensitive ? q : q.toLowerCase();
    let pos = 0;
    let guard = 0;
    while (pos < raw.length && needle && guard++ < 80) {
      const at = hay.indexOf(needle, pos);
      if (at < 0) break;
      if (at > pos) node.appendChild(document.createTextNode(raw.slice(pos, at)));
      const mark = document.createElement('mark');
      mark.className = 'srch-mark';
      mark.textContent = raw.slice(at, at + q.length);
      node.appendChild(mark);
      pos = at + q.length;
    }
    if (pos < raw.length) node.appendChild(document.createTextNode(raw.slice(pos)));
  }

  function openHit(full, line) {
    const views = window.__kunViews || {};
    let vp = views[meta.viewPanel] || views['cd-view'] || null;
    if (!vp) {
      const keys = Object.keys(views);
      for (let i = 0; i < keys.length; i++) {
        if (views[keys[i]] && typeof views[keys[i]].show === 'function') { vp = views[keys[i]]; break; }
      }
    }
    if (!vp || typeof vp.show !== 'function') {
      toast('预览面板还没加载：等场景加载完再点一次', true);
      return;
    }
    const ln = Math.max(1, Number(line) || 1);
    try { vp.show({ path: full, line: ln, query: lastQuery, title: baseName(full) }); }
    catch (e) { toast('打开预览失败：' + ((e && e.message) || e), true); return; }
    // 同时让文件面板翻到父目录并选中该文件（看得见"文件在哪"；失败不影响预览）
    try {
      const fp = window.__kunFiles && window.__kunFiles[meta.filesPanel || 'cd-files'];
      if (fp && typeof fp.locate === 'function') fp.locate(full);
    } catch (e) { wbWarn(e); }
    // 命中已打开并定位 ⇒ 关掉搜索弹窗，把预览让出来（否则弹窗遮住刚跳到的代码）
    try {
      const dr = window.__kunDrawers && window.__kunDrawers[meta.id || 'cd-search'];
      if (dr && typeof dr.close === 'function') dr.close();
    } catch (e) { wbWarn(e); }
    toast('已打开：' + baseName(full) + ' · 第 ' + ln + ' 行');
  }

  function renderResults(res) {
    resultsEl.innerHTML = '';
    const files = res.files || [];
    if (!files.length) {
      const box = el('div', 'srch-empty');
      box.appendChild(el('div', 'srch-empty-ic', '🫥'));
      box.appendChild(el('div', 'srch-empty-t', '没找到「' + res.query + '」'));
      box.appendChild(el('div', 'srch-empty-s', '试试更短的关键字，或确认这个项目里确实有这段内容。'));
      resultsEl.appendChild(box);
      setFoot(res);
      return;
    }
    const sum = el('div', 'srch-sum');
    sum.appendChild(el('span', 'srch-sum-t', (res.filesMatched || files.length) + ' 个文件 · ' + (res.matches || 0) + ' 处命中'));
    if (res.truncated) sum.appendChild(el('span', 'srch-sum-w', '已截断'));
    resultsEl.appendChild(sum);

    files.forEach((f) => {
      const kind = fileKind(f.name);
      const group = el('div', 'srch-file srch-ft-' + kind.key);
      const hd = el('div', 'srch-filehd');
      hd.title = f.path + '\n类型：' + kind.title + '\n双击打开第一处命中';
      const badge = el('span', 'srch-ft', kind.label);
      badge.title = kind.title;
      const name = el('span', 'srch-fname', f.name);
      const dir = el('span', 'srch-fdir', dirOf(f.rel) || '（项目根）');
      const cnt = el('span', 'srch-fcnt', (f.matches.length >= (res.perFileLimit || 25) ? (f.matches.length + '+ 处') : (f.matches.length + ' 处')));
      hd.appendChild(badge); hd.appendChild(name); hd.appendChild(dir); hd.appendChild(cnt);
      hd.addEventListener('dblclick', function (ev) {
        ev.preventDefault();
        if (f.matches[0]) openHit(f.path, f.matches[0].line);
      });
      group.appendChild(hd);
      const hits = el('div', 'srch-hits');
      f.matches.forEach((m) => {
        const hit = el('div', 'srch-hit');
        hit.tabIndex = 0;
        hit.title = f.path + ':' + m.line + '\n双击打开并定位到这一行';
        const ln = el('span', 'srch-ln', String(m.line));
        const tx = el('span', 'srch-tx');
        paintText(tx, m.text || '', lastQuery, lastCase);
        hit.appendChild(ln); hit.appendChild(tx);
        hit.addEventListener('click', function () {
          Array.prototype.forEach.call(resultsEl.querySelectorAll('.srch-hit.sel'), (x) => x.classList.remove('sel'));
          hit.classList.add('sel');
        });
        hit.addEventListener('dblclick', function (ev) {
          ev.preventDefault();
          openHit(f.path, m.line);
        });
        hit.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter') { ev.preventDefault(); openHit(f.path, m.line); }
        });
        hits.appendChild(hit);
      });
      group.appendChild(hits);
      resultsEl.appendChild(group);
    });
    setFoot(res);
  }

  function runSearch(force) {
    const q = input.value.trim();
    if (!q) {
      token++;
      showDefault();
      setFoot(null);
      if (queued) queued = false;
      return;
    }
    if (!force && q.length < 2) return;
    if (busy) { queued = true; return; }
    if (!root) {
      showNoProject();
      return;
    }
    if (!F || typeof F.search !== 'function') {
      showError('搜索接口还没加载：主进程 / 预加载是旧版', '重启一次工作台后可用（全局搜索是新增 IPC）。');
      toast('全局搜索要重启一次工作台才生效', true);
      return;
    }
    const my = ++token;
    const cs = caseBtn.classList.contains('is-on');
    lastQuery = q;
    lastCase = cs;
    queued = false;
    setBusy(true);
    showLoading(q);
    Promise.resolve(F.search(root, q, { caseSensitive: cs })).then((res) => {
      if (disposed) return;
      if (my !== token) { setBusy(false); if (queued) { queued = false; runSearch(true); } return; }
      setBusy(false);
      if (!res || !res.ok) {
        showError((res && res.err) || '搜索失败');
        setFoot(null);
        toast((res && res.err) || '搜索失败', true);
        return;
      }
      renderResults(res);
      if (queued) { queued = false; runSearch(true); }
    }).catch((e) => {
      if (disposed) return;
      if (my !== token) { setBusy(false); return; }
      setBusy(false);
      showError('搜索失败：' + ((e && e.message) || e));
      setFoot(null);
      toast('搜索失败：' + ((e && e.message) || e), true);
    });
  }

  function applyRoot(nr, name, manual) {
    const next = String(nr || '');
    const wasManual = manualRoot;
    const changed = next !== root;
    root = next;
    project = String(name || '');
    manualRoot = !!manual && !!root;
    resetBtn.style.display = manualRoot ? '' : 'none';
    if (changed) {
      token++;
      lastQuery = '';
      resultsEl.innerHTML = '';
      setFoot(null);
      if (root) showDefault(); else showNoProject();
    } else if (wasManual !== manualRoot) {
      showDefault();
    }
    scopeEl.textContent = root
      ? (manualRoot ? '目录（手选）：' + root : '项目：' + (project ? project + ' · ' : '') + root)
      : '没有当前项目（点这里重读）';
    input.placeholder = manualRoot ? '搜索手选目录的文件内容…' : '搜索项目文件内容…';
    scopeEl.title = !root
      ? '没有当前项目；点一下重新读取，或在 AI·项目 标题栏接入目录'
      : (manualRoot ? '手动选择的搜索目录；点「回到项目」恢复' : '当前项目根；点「选目录」可临时换一个目录');
    updateButtons();
    if ((changed || wasManual !== manualRoot) && root) {
      setTimeout(function () {
        if (disposed || !root) return;
        try { input.focus(); } catch (e) { wbWarn(e); }
      }, 30);
    }
  }

  function rerunIfQuery() {
    if (!input.value.trim()) return;
    clearTimeout(debounceTimer);
    setTimeout(function () { if (!disposed) runSearch(true); }, 0);
  }

  function refreshScope() {
    manualRoot = false;
    resetBtn.style.display = 'none';
    if (meta.root) {
      applyRoot(meta.root, meta.projectName || '');
      rerunIfQuery();
      return;
    }
    scopeEl.textContent = '正在读取当前项目…';
    if (!window.app || typeof window.app.sceneProjects !== 'function') {
      applyRoot('', '');
      showError('项目接口还没加载', '主进程 / 预加载是旧版，重启一次工作台。');
      return;
    }
    Promise.resolve(window.app.sceneProjects(meta.scenario || '', '')).then((r) => {
      if (disposed) return;
      const cur = r && r.ok && r.current;
      if (!cur || !cur.root) { applyRoot('', ''); showNoProject(); return; }
      applyRoot(cur.root, cur.name || '');
      rerunIfQuery();
    }).catch((e) => {
      if (disposed) return;
      applyRoot('', '');
      showError('读取当前项目失败：' + ((e && e.message) || e));
    });
  }

  // Esc 交给抽屉统一收；这里只处理回车 / 输入即搜 / 大小写 / 范围重读
  input.addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      clearTimeout(debounceTimer);
      runSearch(true);
    }
  });
  input.addEventListener('input', function () {
    clearTimeout(debounceTimer);
    const q = input.value.trim();
    if (!q) { runSearch(false); return; }
    if (q.length < 2) return;
    debounceTimer = setTimeout(function () { runSearch(false); }, 450);
  });
  searchBtn.addEventListener('click', function (ev) { ev.preventDefault(); clearTimeout(debounceTimer); runSearch(true); });
  caseBtn.addEventListener('click', function (ev) {
    ev.preventDefault();
    const on = !caseBtn.classList.contains('is-on');
    caseBtn.classList.toggle('is-on', on);
    caseBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    caseBtn.title = on ? '区分大小写（点一下改为不区分）' : '不区分大小写（点一下改为区分）';
    if (input.value.trim()) { clearTimeout(debounceTimer); runSearch(true); }
  });
  scopeEl.addEventListener('click', function () { if (!manualRoot) refreshScope(); });
  scopeEl.addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); if (!manualRoot) refreshScope(); }
  });
  pickBtn.addEventListener('click', function (ev) {
    ev.preventDefault();
    if (pickBusy) return;
    const PA = window.app;
    if (!PA || typeof PA.pickFolder !== 'function') {
      toast('这个壳还没有「选目录」接口，重启一次工作台后可用', true);
      return;
    }
    pickBusy = true;
    pickBtn.disabled = true;
    pickBtn.textContent = '选择中…';
    Promise.resolve(PA.pickFolder({ title: '选择全局搜索范围（文件夹）', buttonLabel: '搜这个目录' })).then(function (picked) {
      if (disposed) return;
      if (!picked) return;                       // 用户取消：保持当前范围
      applyRoot(picked, '', true);
      if (input.value.trim()) rerunIfQuery(); else showDefault();
      try { input.focus(); } catch (e) { wbWarn(e); }
    }).catch(function (e) {
      if (disposed) return;
      toast('选目录失败：' + ((e && e.message) || e), true);
    }).then(function () {
      if (disposed) return;
      pickBusy = false;
      pickBtn.disabled = false;
      pickBtn.textContent = '选目录';
    });
  });
  resetBtn.addEventListener('click', function (ev) {
    ev.preventDefault();
    refreshScope();
  });

  // 每次抽屉打开：项目可能换过，重新读一次；但用户手选的目录保持不动（要回项目走「回到项目」）。
  const wrapEl = body.closest ? body.closest('.panel-drawer') : null;
  if (wrapEl) wrapEl.addEventListener('drawer-open', function () {
    if (!disposed && !manualRoot) refreshScope();
  });

  refreshScope();

  return () => {
    disposed = true;
    token++;
    clearTimeout(debounceTimer);
  };
};
