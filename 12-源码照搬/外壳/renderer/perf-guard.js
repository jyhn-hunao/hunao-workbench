// 性能档（2026-12-04）：主进程 perf-guard 判「AI 流式生成把 GPU 打满」时推 perf:state 过来，
//   这里只把状态挂到 <html data-perf="busy">，具体减负规则在 styles-perf.css（不动布局与信息）。
//   为什么走状态位而不是各面板自己判断：阈值只有主进程一处真源，渲染层不重复采样。
(function () {
  const html = document.documentElement;
  function apply(s) {
    const b = !!(s && s.busy);
    if (b) html.dataset.perf = 'busy'; else delete html.dataset.perf;
    window.__perfBusy = b;
  }
  try {
    if (window.app && typeof window.app.onPerfState === 'function') window.app.onPerfState(apply);
    if (window.app && typeof window.app.getPerfState === 'function') {
      window.app.getPerfState().then(apply).catch(function () { /* 拿不到就当常态 */ });
    }
  } catch (e) { /* 可静默：preload 老版本没有这一位时保持常态档，不影响使用 */ }
})();
