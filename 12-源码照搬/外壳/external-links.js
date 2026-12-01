// external-links.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 19）
//
// 把 webview 里的外链统一交给系统默认浏览器，不在工作台里开新窗口。
// 按分区（partition）分三种策略，别一刀切：
//   · webai-*（内置网页版 AI）：弹窗放行，用登录小窗（560×720，共用 persist 分区登录态）；导航完全照浏览器来，不接管。
//   · embed-*（嵌进来的站点面板，如 B 站）：⛔ 不弹系统浏览器 —— 面板自己有「在浏览器打开」按钮；
//       target=_blank / window.open 改成**就地打开**（否则点了没反应），will-navigate 与 iframe 导航一律放行。
//   · 其它 webview：外链开系统浏览器；内部地址（127.0.0.1 / localhost / file: / dsh-app: 等）放行。
//
// 注册时机：require 时立刻 app.on('web-contents-created')，早于任何窗口创建。
// 只接 getType() === 'webview' 的 contents —— 主窗口自己有处理，重复接管会双开浏览器。

module.exports = function register(ctx) {
  const app = ctx.app;
  const shell = ctx.shell;
  const warnOnce = ctx.warnOnce;

  // ---- 外链统一交给系统默认浏览器（对话里的网址点一下就跳默认浏览器）----
  // 原因：Harness 界面跑在 <webview> 里，那是独立 webContents，
  // 主窗口上的 setWindowOpenHandler / will-navigate 管不到它 →
  // 对话里的网址（GFM 自动链接，target=_blank）以往在应用内弹窗或毫无反应。
  // 这里对 guest(webview) 内容统一接管：外部 http(s)/mailto 交给系统默认浏览器，
  // 本地/内部地址（Harness 127.0.0.1:3080、个人站 :31238、file:// 等）保持原行为。
  //
  // ★例外：「内置网页版 AI」的窗口（渲染器用 partition="persist:webai-<key>" 建，见
  //   renderer\renderers.js 的 WEB_AI）必须"像浏览器一样"，否则两头坏（2026-09-20 实测）：
  //   ① 它们自己会跳：智谱加载 2.2 秒后自家 iframe 带着 refer__991 参数再跳一次、
  //      千问点"登录"要跳 passport.qianwen.com（阿里账号域）。一拦就 e.preventDefault()
  //      → 登录框根本出不来（用户报「智谱和千问无法登陆」）；
  //   ② 一拦的同时还会 shell.openExternal() → 一开 GUI 预热时豆包/智谱的页面自己一跳，
  //      用户的系统浏览器就被弹出来了（用户报「打开 dsh 之后就会自动打开豆包和智谱的网页」）。
  //   所以：这些 guest 的导航一律放行；它们的 window.open（登录小窗、文档链接）在应用内开小窗，
  //   并沿用原分区（小窗里的登录态要能回到主窗口）。识别方式：会话存储目录里带 Partitions\webai-<key>
  //   （contents.session.getStoragePath() 是公开 API，探针已核实取到 "webai-chatglm" 这种名字）。
  const INTERNAL_PROTOCOLS = /^(file|about|data|blob|devtools|dsh-app|chrome-extension|ws|wss):/i;
  const INTERNAL_HOSTS = { '127.0.0.1': true, 'localhost': true, '::1': true };
  const EXTERNAL_PROTOCOLS = /^(https?|mailto):/i;

  function guestPartition(contents) {
    try {
      const m = /[\\/]Partitions[\\/](.+)$/.exec(contents.session.getStoragePath() || '');
      return m ? m[1] : '';
    } catch (e) { return ''; }
  }

  function isInternalUrl(u) {
    if (!u) return true;
    if (INTERNAL_PROTOCOLS.test(u)) return true;
    try {
      return INTERNAL_HOSTS[new URL(u).hostname] === true;
    } catch (e) {
      return true;
    }
  }

  function openInSystemBrowser(u) {
    try {
      if (EXTERNAL_PROTOCOLS.test(u)) { shell.openExternal(u); return true; }
    } catch (e) { warnOnce("main", e) }
    return false;
  }

  app.on('web-contents-created', function (event, contents) {
    let type = '';
    try { type = contents.getType(); } catch (e) { return; }
    if (type !== 'webview') return;   // 主窗口已有自己的处理，不重复接管
    const part = guestPartition(contents);
    const webai = /^webai-/.test(part);   // 内置网页版 AI 的窗口
    // 2026-10-19 host: B站 scene opens Edge immediately. Embedded web panels (persist:embed-*)
    //   used to send EVERY external link / popup to openInSystemBrowser() -> system browser.
    //   For these partitions we now BLOCK instead (the panel has its own "open in browser" button).
    const isEmbed = /^embed-/.test(part);
    try {
      contents.setWindowOpenHandler(function (details) {
        if (isInternalUrl(details.url)) return { action: 'allow' };
        // 2026-10-19（bv-ai 反馈 · 宿主：「首页点视频/搜索没反应」）：embed 里 target=_blank / window.open 的链接
        //   以前直接 deny ⇒ 点了没反应。改成**就地打开**（照 scripts/sidebar.js L72-75 的写法）：
        //   不开新窗口、不弹系统浏览器，就在这个面板里继续走。
        if (isEmbed) {
          try { if (/^(https?:\/\/|file:\/\/)/.test(details.url || '')) contents.loadURL(details.url); } catch (e) { warnOnce("main", e) }
          return { action: 'deny' };
        }
        if (webai) {
          return {
            action: 'allow',
            overrideBrowserWindowOptions: {
              width: 560, height: 720, autoHideMenuBar: true,
              webPreferences: { partition: 'persist:' + part },   // 登录小窗与主窗口共用登录态
            },
          };
        }
        openInSystemBrowser(details.url);
        return { action: 'deny' };
      });
    } catch (e) { warnOnce("main", e) }
    if (webai) return;   // 内置网页版 AI：导航完全照浏览器来，不接管
    contents.on('will-navigate', function (e, url) {
      if (isInternalUrl(url)) return;
      if (isEmbed) return;                            // 2026-10-19 embed: 就地导航（不弹系统浏览器、也别拦页面自己的跳转）
      if (openInSystemBrowser(url)) e.preventDefault();
    });
    try {
      contents.on('will-frame-navigate', function (e) {
        const url = e && e.url;
        if (!url || isInternalUrl(url)) return;
        if (isEmbed) return;                            // 2026-10-19 embed: iframe 导航也放行（B站的内部 iframe 全靠它）
        if (openInSystemBrowser(url)) e.preventDefault();
      });
    } catch (e) { warnOnce("main", e) }
  });

  return {};
};