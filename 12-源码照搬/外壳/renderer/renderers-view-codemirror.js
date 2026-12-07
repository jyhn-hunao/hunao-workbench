// renderers-view-codemirror.js —— CodeMirror 按需加载（2026-12-07 从 renderers-view.js 拆出）
//
// 首次打开文本预览/编辑时调用；core → 基础模式 → 依赖它们的模式，串行注入。
// 失败 resolve(false)，调用方退回 textarea；状态挂在 window.__cmLoadPromise，⟳ 重复加载不会重复注入。

/* global wbWarn */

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
