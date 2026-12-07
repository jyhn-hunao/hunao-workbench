// 渲染分区 · review（2026-12-07 · 超线拆分）
//
// 本组面板：review-files · review-doc
// 从 renderers-devfiles.js 按面板边界整段切出：只为把单文件压到 1500 行红线以内，块内实现一行未改。
//
// ⚠ 本文件**不声明** var renderers = {}（那是 renderers.js 的活），只往上面挂 type；
// ⚠ 顶层声明一律 function，不用 const/let —— ⟳ 会带时间戳重复加载本文件，重复声明会直接报错；
// ⚠ 加载顺序：renderers.js 在前（建对象 + 共享 helper），本文件在后（挂 type）。
//
// 自带 sr* 迷你 Markdown / 路径 / 预览工具（原文件 1107-1328 行），review-files / review-doc 共用。
//
/* global el, flowFindView, makePanel, renderers, wbWarn, wireHeadNoDrag */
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
