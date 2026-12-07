// 渲染分区 · dev-harness（2026-12-07 · 超线拆分）
//
// 本组面板：harness
// 从 renderers-dev.js 整段切出，块内实现一行未改；加载顺序见 index.html。
//
/* global HARNESS_WIDE_CSS, HARNESS_WIDE_PIN_JS, ensureHarnessRotateSubs, harnessFixJs, el, mountProjectSwitch, mountSessionRail, panelPartition, renderers, soloHarnessPartition, wbWarn */
renderers.harness = (body, meta, head) => {
  body.classList.add('harness-panel');

  // 标题栏（标题行）加「重新加载」按钮 + 精简模式状态
  let wv = null;
  let hostTimer = null;   // 加载后注入兜底窗口（12s）
  let pinTimer = null;    // 常驻轻量 tick（6s：只调 __pinTick，不再整份重投）
  let pinFullTimer = null; // 整份脚本兜底重投（60s：防 webview 内部重载后守卫失效）
  let followTimer = null; // 会话带项目走：2s 一拍读「本分区当前会话」（只对写了 sessionProjectFollow 的面板开）
  let cssDone = false;    // 本页样式只插一次（换页 dom-ready 复位）
  let fixDone = false;    // 本页 fix/pin 脚本只装一次（之后只取轻量状态，不再每轮重投 25KB）
  // 2026-12-03：首轮注入失败计数。webview 刚挂上时 guest 还没就绪，HARNESS_FIX_JS 会抛
  //   「GUEST_VIEW_MANAGER_CALL: Script failed to execute」——下一轮本来就会重试，不必按错误刷日志；
  //   连续失败 3 次才说明脚本真坏了，报一次（injectWarned）不刷屏。
  let injectFails = 0;
  let injectWarned = false;
  // 2026-12-02：重载去重必须放在 injectFix 外 —— 原来它是 injectFix 的局部变量，每 2.5 秒重进都归零，
  //   同一个 needReloadAt 会被反复触发（日志里一次启动 4~5 条 `[pin] reload panel`，expected 与 stored 还相等）。
  let lastPinReloadAt = 0;
  let disposed = false;   // 场景切换后停止一切注入
  let switchCleanup = null;   // 项目下拉的菜单挂在 body 上，场景重建时要摘掉
  let rail = null;            // 会话条（主 + 临时）
  let railCleanup = null;

  // 会话条切换（2026-11-13）：只改「本面板显示哪条会话」，不改场景配置。
  // 1. 写覆盖层 + 本面板分区的会话键（引擎按这个键决定打开哪条）→ 2. 重载本 webview，
  //    新注入的钉会话脚本读到覆盖层，按新会话收敛。（分区是面板私有的，写键不会互抢）
  function switchSession(target) {
    return new Promise((resolve) => {
      const id = String((target && target.id) || '');
      const title = String((target && target.title) || '');
      if (!id) { resolve({ ok: false, err: '缺少会话 id' }); return; }
      if (!wv || typeof wv.executeJavaScript !== 'function') { resolve({ ok: false, err: '对话窗口还没加载好' }); return; }
      const js = "(() => { try {"
        + "sessionStorage.setItem('app_pin_override', JSON.stringify(" + JSON.stringify({ id: id, title: title }) + "));"
        + "sessionStorage.removeItem('app_pin_reloads');"
        + "sessionStorage.removeItem('app_pin_reload_at');"
        + "const k = 'dsh.sessions.current';"
        + "const cur = JSON.parse(localStorage.getItem(k) || '{}');"
        + "localStorage.setItem(k, JSON.stringify(Object.assign({}, cur, { sessionId: " + JSON.stringify(id) + " })));"
        + "return true; } catch (e) { return false; } })()";
      wv.executeJavaScript(js).then(function (ok) {
        if (!ok) { resolve({ ok: false, err: '写会话存储失败（本面板分区不可写）' }); return; }
        try { wv.reload(); } catch (e) { wbWarn(e) }
        resolve({ ok: true });
      }, function (err) { resolve({ ok: false, err: String((err && err.message) || err) }); });
    });
  }

  // 2026-12-01（用户：标题行不该常驻工程诊断）：
  //   正常状态一个字都不显示；只有真异常（未绑定 / 未切到 / 引擎还要选工作区）才出警示小字。
  //   原来常驻的「🔄 重新加载」、可点的「忘掉绑定重新匹配」，以及 精简 / 铺满 / 已钉 / 气泡
  //   这些排障信息，统一收进「⋯」菜单 —— 标题行只留一枚 26px 按钮。
  const diag = el('span', 'harness-diag', '');
  diag.style.display = 'none';
  let diagDetail = '';          // ⋯ 菜单里展开的完整诊断（多行纯文本）
  const resetBind = () => {
    try {
      if (!wv || !wv.executeJavaScript) return;
      // 只清本面板的绑定（键名带面板 id），别把其它 AI 面板的记忆一起清掉
      const js = "try{localStorage.removeItem('app_pin_bind_v2:" + PANEL_KEY + "')}catch(e){}; 'ok'";
      wv.executeJavaScript(js)
        .then(() => { try { wv.reload(); } catch (e) { wbWarn(e) } })
        .catch(() => { /* ignore */ });
    } catch (e) { wbWarn(e) }
  };
  const moreBtn = el('button', 'file-refresh harness-more', '⋯');
  moreBtn.type = 'button';
  moreBtn.title = '更多：重新加载 / 重新匹配会话 / 诊断信息';
  const moreMenu = el('div', 'ai-project-menu harness-more-menu');
  moreMenu.setAttribute('role', 'menu');
  moreMenu.style.display = 'none';
  document.body.appendChild(moreMenu);
  let moreOpen = false;
  const closeMore = () => { moreOpen = false; moreMenu.style.display = 'none'; };
  const placeMore = () => {
    const r = moreBtn.getBoundingClientRect();
    moreMenu.style.left = Math.round(Math.max(6, Math.min(r.left, window.innerWidth - 372))) + 'px';
    moreMenu.style.top = Math.round(r.bottom + 4) + 'px';
    moreMenu.style.minWidth = '320px';
  };
  const moreRow = (text, sub, fn) => {
    const it = el('button', 'ai-project-item');
    it.type = 'button';
    const line = el('span', 'ai-project-line');
    line.appendChild(el('span', 'ai-project-name', text));
    it.appendChild(line);
    if (sub) it.appendChild(el('span', 'ai-project-path', sub));
    it.addEventListener('click', (ev) => { ev.stopPropagation(); fn(); });
    return it;
  };
  const paintMore = () => {
    moreMenu.innerHTML = '';
    moreMenu.appendChild(moreRow('重新加载对话窗口', '引擎页重载；会话与草稿不丢', () => {
      closeMore();
      if (wv) wv.setAttribute('src', wv.getAttribute('src') || '');
      else load();
    }));
    moreMenu.appendChild(moreRow('重新匹配会话', '忘掉记住的标题，按会话名重新找一次', () => { closeMore(); resetBind(); }));
    const d = el('div', 'harness-more-diag');
    d.textContent = diagDetail || '（暂无诊断信息）';
    moreMenu.appendChild(d);
  };
  moreBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (moreOpen) { closeMore(); return; }
    placeMore();
    moreMenu.style.display = '';
    moreOpen = true;
    paintMore();
  });
  const onMoreDown = (ev) => {
    if (!moreOpen) return;
    if (moreMenu.contains(ev.target) || moreBtn.contains(ev.target)) return;
    closeMore();
  };
  document.addEventListener('pointerdown', onMoreDown, true);
  const onMoreKey = (ev) => { if (ev.key === 'Escape') closeMore(); };
  document.addEventListener('keydown', onMoreKey, true);
  if (head) {
    head.classList.add('file-head');
    const acts = el('div', 'file-head-acts ai-head-acts');
    // 顺序：异常小字在左、⋯ 在最右。正常时小字不占位，标题行只剩一枚按钮。
    acts.appendChild(diag);
    acts.appendChild(moreBtn);
    // 2026-11-30：面板级「换会话」按钮已撤。8 个场景共用一条主会话后，换一条必须整台
    //   工作台一起换；入口收在人格场景左侧「对话」列表与各场景右侧「新对话」。
    //   换绑后由 APP_REFRESH_HARNESS 只重挂当前场景的 AI 对话面板（新分区 + 新 SESSION_ID）。
    if (meta && meta.id) {
      ensureHarnessRotateSubs();
      // 本面板的重载器：非全局换会话按 panelId 调它，只重建这一块（当前全局路径已走 APP_REFRESH_HARNESS）
      window.__harnessReload = window.__harnessReload || {};
      window.__harnessReload[meta.id] = () => {
        try {
          if (!wv) return;
          // 2026-11-17（P0：换会话后面板停在「选择工作区」空白页）：换会话改了场景 json 的绑定，
          //   但 webview 的分区名带绑定 sessionId 后 8 位（见 panelPartition），注入脚本的 SESSION_ID 也是创建时的旧值
          //   ⇒ 旧分区里 dsh.sessions.current 仍是**已归档的旧会话**，只 reload 引擎就打不开它，退到无会话欢迎页。
          //   ⇒ 必须按新 meta 重建（新分区 + 新 SESSION_ID）；只重建"本窗口网格里确实挂着的这一个面板"，
          //     在别的窗口/场景的，由那个窗口自己重建（这里 if 不成立就退回单面板 reload）。
          const sid = String(meta.id || '').replace(/["\\]/g, '\\$&');
          const here = document.querySelector('.panel[data-panel-id="' + sid + '"]');
          if (here && typeof window.APP_RELOAD_SCENE === 'function') {
            const sceneId = String((here.__meta && here.__meta.scenario) || meta.scenario || '');
            const done = window.APP_RELOAD_SCENE(sceneId || undefined);
            if (done && typeof done.catch === 'function') {
              done.catch((e) => {
                try { window.__tbsToast('面板重建失败：' + ((e && e.message) || e) + '（可切走再切回本场景）', true, 8000); } catch (x) { wbWarn(x) }
              });
            }
            return;
          }
          // 兜底：面板不在这张网格里（别的窗口会自己重建）⇒ 老做法，先摘掉会话条的临时覆盖再 reload
          const back = () => { try { if (wv && wv.reload) wv.reload(); } catch (e) { wbWarn(e) } };
          if (typeof wv.executeJavaScript === 'function') {
            wv.executeJavaScript("try{sessionStorage.removeItem('app_pin_override')}catch(e){}; 'ok'")
              .then(back, back);
          } else back();
        } catch (e) { wbWarn(e) }
      };
    }
    // 桌宠参数不挂标题栏：统一走「设置 → 人格」卡（2026-11-25）。
    head.appendChild(acts);
    // 程序开发场景：标题栏再加一个「项目」按钮（换项目 = 换会话 + 换 Git 仓库 + 文件面板跟过去）
    if (meta.projectSwitch) switchCleanup = mountProjectSwitch(meta, acts);
    // 会话条（2026-11-13）：一个场景多条会话（主 + 临时），这里能看到 / 能新建 / 能切。
    // 2026-11-30：一个 agent 一条主会话 ⇒ 全局只有 pet-convs 一个切换入口；
    //   其余 AI 面板的 json 已写 `sessionRail: false`，面板级会话条不再挂（否则只在单面板里切，等于绕开全局换绑）。
    if (meta.sessionRail !== false && meta.sessionId && window.app && typeof window.app.sceneSessions === 'function') {
      rail = mountSessionRail(meta, acts, switchSession);
      if (rail) {
        railCleanup = rail.cleanup;
        window.__railRefresh = window.__railRefresh || {};
        window.__railRefresh[String(meta.id)] = rail.reset;
      }
    }
  }

  const msg = el('div', 'harness-loading', '正在加载对话窗口…');
  body.appendChild(msg);

  // 内嵌窗口只显示聊天框：隐藏左侧菜单栏、右侧详情列、对话区顶部标题栏、对话轨迹 turn rail、宽度拖条。
  // 主策略 = CSS 优先（不依赖 JS）：应用框架带内联 grid-template-columns 且含 minmax(0,1fr) 中列，
  // 用 !important 强制成 0 / 1fr / 0；标题栏 data-phase>header、拖条 data-width-handle、手柄 data-side 稳定属性。
  // 兜底 = JS 常驻（MutationObserver + 定时器）纠正 React 重渲染。
  // 2026-11-26 修「AI 面板会话没铺满」（用户截图：消息挤在右侧约 380px 窄条、左边整片空）：
  //   真因在引擎 0.2.2 的 AppFrame —— 它把三列写成**显式定位**（`AppFrame.tsx:296` 内联
  //   `${sidebar}px minmax(0,1fr) minmax(0px,Npx)`，而 `.sidebarCol` 是 grid-column:1、
  //   `.centerCol` 是 grid-column:2、`.rightbarCol` 是 grid-column:3，写在 AppFrame.module.css）。
  //   旧规则只把列定义压成单列 `minmax(0, 1fr)`，**没动子元素的 grid-column**：
  //   定义里只剩 1 列，`.centerCol` 的 `grid-column: 2` 会**创建一条隐式 auto 列** ——
  //   auto 列宽度由内容决定，于是会话列塌成内容宽（实测 366/384px）；第 1 列的 1fr 没人用，
  //   就空在左边。这就是「左边全空、内容贴右边一条」的形态。
  //   ★列定义与子元素定位必须成对改★：压单列的同时把所有直接子元素归到第 1 列（`> * { grid-column: 1 / -1 }`）。
  //   0.2.2 的 AppFrame 根只有一个 CSS Module 类（`css.frame`），所以用 `[class*="frame"]` 收窄，
  //   不再用裸 `[style*=...]` —— 那会误伤页面里别的内联 grid（composer 等处），把它们也压成单列造成重叠。
  //   CSS 这半边只作 JS 没跑起来时的兜底；精确纠正在下面 HARNESS_FIX_JS 的 fix() 里（按 chat-flow 定位 center）。
  // 2026-12-01（用户反馈：点左上「会话列表」开关只灰一层、列表不出来）：
  //   引擎侧栏是 grid 第 1 列；面板窄时点开关走的是「抽屉」（遮罩 + 覆盖层）。
  //   此前无条件 `display:none` 侧栏 + 把 grid 压成单列 ⇒ 遮罩出来了、列表被我们压掉，看着就是 bug。
  //   **只给程序开发开**（用户口径：只有这一处需要原生的目录 / 会话切换，别的场景用不到）：
  //   面板 json 写 `nativeSidebar: true` 才放开引擎左列；其余面板保持「只显示聊天框」，
  //   并且把那个会出灰罩的开关一起收掉（见下面 [data-shell-leading] / [data-sidebar-mask]）。
  const NATIVE_SIDE = !!(meta && meta.nativeSidebar);
  // ★右侧抽屉（2026-12-07：会话里点文件链接 / 交付物卡片「没反应」）★
  //   引擎 0.2.2-rc.5 的 DOM 契约（dsh-client-ui-layout/AppFrame + dsh-client-ui-sidebar-right）：
  //     · 右栏容器 = frame 的直接子元素，带稳定属性 [data-rightbar-col]（class 是 CSS Module 哈希，不可依赖）；
  //     · frame[data-rightbar-collapsed] = 收起（轨道宽 0）；frame[data-rightbar-fullscreen] = 全屏呈现；
  //       面板自身 [data-sidebar-right-panel="push"|"fullscreen"]，宽度由引擎内联写在 panel 上。
  //     · 会话里的文件链接、工具行引用都走 ctx.sidebarRight.openResource() ⇒ 右栏展开并挂 documentpreview。
  //   以前这里无条件 display:none 右栏 ⇒ tab 其实已经打开了、容器被我们藏住，表现就是「点了没反应」。
  //   现在：收起照旧不占位；展开时 overlay 抽屉贴右浮出，不挤压对话列；全屏呈现（窄面板 <768 引擎自动全屏）跨满整行。
  //   ⚠ 只认 [data-rightbar-col]，别再按 [class*="rightbarCol"] 一刀切；老版 [data-side="details"] 兜底仍藏。
  const HARNESS_RIGHTBAR_CSS = [
    '[class*="frame"][data-rightbar-collapsed]:not([data-rightbar-fullscreen]) > [data-rightbar-col] { display: none !important; }',
    // 层级压在 shell.overlay(20) 之下：菜单 / 弹层还得浮在抽屉上面
    '[class*="frame"] > [data-rightbar-col] { z-index: 15; }',
    // 引擎按面板宽算出的 panel 宽（约 45%）可能比抽屉容器大：限到 100%，别顶出容器外
    '[class*="frame"] [data-rightbar-col] [data-sidebar-right-panel] { max-width: 100% !important; }',
    // 全屏呈现：引擎此时给右栏的轨道宽是 0，不跨格就只剩 0 宽
    '[class*="frame"][data-rightbar-fullscreen] > [data-rightbar-col] {' +
      ' grid-area: 1 / 1 / 2 / -1 !important;' +
      ' width: 100% !important;' +
      ' }'
  ].join('\n');
  const HARNESS_RIGHTBAR_DRAWER_CSS = [
    // 单列布局里右栏没有自己的列：与对话列同格、右对齐，等同一张从右边滑出的抽屉
    '[class*="frame"][style*="grid-template-columns"]:not([data-rightbar-fullscreen]) > [data-rightbar-col] {' +
      ' grid-area: 1 / 1 / 2 / -1 !important;' +
      ' justify-self: end !important;' +
      ' width: min(560px, 58%) !important;' +
      ' max-width: 100% !important;' +
      ' box-sizing: border-box !important;' +
      ' background: var(--dsw-alias-bg-base, #fff);' +
      ' border-left: 1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.28));' +
      ' box-shadow: -16px 0 40px rgba(0, 0, 0, .18);' +
      ' }'
  ].join('\n');
  const HARNESS_CHAT_CSS = NATIVE_SIDE ? [
    // 只收宽度拖条；左侧留引擎自己（会话列表 / 项目切换），右侧留给文件预览抽屉
    '[class*="frame"][style*="grid-template-columns"] [data-side="details"] { display: none !important; }',
    '[class*="frame"][style*="grid-template-columns"] [data-width-handle] { display: none !important; }',
    HARNESS_RIGHTBAR_CSS,
    HARNESS_WIDE_CSS
  ].join('\n') : [
    '[class*="frame"][style*="grid-template-columns"] { grid-template-columns: minmax(0, 1fr) !important; }',
    '[class*="frame"][style*="grid-template-columns"] > * { grid-column: 1 / -1 !important; }',
    // 侧栏：0.2.2 用 CSS Module 的 sidebarCol（`data-side` 只在宽度拖条上），两套选择器都留 —— 老版靠 data-side，新版靠类名。
    '[class*="frame"][style*="grid-template-columns"] [class*="sidebarCol"] { display: none !important; }',
    '[class*="frame"][style*="grid-template-columns"] [data-side="sidebar"], [class*="frame"][style*="grid-template-columns"] [data-side="details"] { display: none !important; }',
    // 2026-12-07：右栏不再整列藏掉 —— 文件预览抽屉要它（见 HARNESS_RIGHTBAR_CSS）
    HARNESS_RIGHTBAR_CSS,
    HARNESS_RIGHTBAR_DRAWER_CSS,
    // 2026-12-01：侧栏收掉之后，面板上还留着「抽屉开关」和一个抽屉遮罩（点开只有一层灰、列表不出来）
    //   —— 开关与遮罩一起藏掉，这里根本不给「展开」的入口。
    '[class*="frame"][style*="grid-template-columns"] [data-shell-leading], [class*="frame"][style*="grid-template-columns"] [data-sidebar-mask] { display: none !important; }',
    '[class*="frame"][style*="grid-template-columns"] [data-phase] > header { display: none !important; }',
    '[class*="frame"][style*="grid-template-columns"] [data-width-handle] { display: none !important; }',
    // 文字铺满：老写法 `[data-phase] { --dsh-chat-content-width: 100% !important }` 在引擎 0.1.6 上
    // **整条空转**（[data-phase] 不是会话相位容器、变量也不是在别处算的）——详见文件上方
    // 「会话列铺满」那段实测说明。现在改成盖 max-width + 沿祖先链压变量，与场景 0 共用同一组常量。
    HARNESS_WIDE_CSS
  ].join('\n');

  // 聊天气泡 + 不显示思考过程（2026-11-18 用户要求）：面板级开关，只有写了 chatStyle/bubble 或 hideThinking 的面板才注入。
  // 依据引擎 ui-chat 的 DOM 契约（0.2.1-rc.3 里 dsh-client-ui-chat/lib/client.js 实测）：
  //   · 用户消息本身就是气泡（MessageItem 的 bubble 类，引擎自带，这里不动）
  //   · 过程折叠条 = [data-turn-process]（"思考 · N 步 · 12s"那一行）
  //   · 过程节点 = [data-chat-flow-kind="turn-process"]（展开后的步骤 / 工具卡都在它里面）
  //   · 答案 = [data-chat-flow-kind="assistant-step"]，顶层的才带 data-chat-flow-key
  // ⚠ 这些 data 属性是引擎内部契约，升级换版就可能变 —— 所以 diag 里回显命中数（见 BUBBLE_DIAG_JS），
  //   别当它永久有效；命中 0 说明选择器漂了，回来改这一组即可。
  const WANT_BUBBLE = !!(meta && (meta.chatStyle === 'bubble' || meta.hideThinking === true));
  const HARNESS_BUBBLE_CSS = [
    // 0. 整条对话流收紧一点（引擎默认 16px，聊天观感偏松；只影响本面板）
    '[data-chat-flow] { --dsh-chat-flow-gap: 12px; }',
    // 1. 过程区整块不显示（思考、工具调用、子代理步骤都在里面）
    '[data-chat-flow] [data-chat-flow-kind="turn-process"]:not([data-turn-process-answer]) { display: none !important; }',
    '[data-chat-flow] [data-turn-process] { display: none !important; }',
    '[data-chat-flow] [data-step-process] { display: none !important; }',
    // 2. 助手回答：左侧气泡
    //    层次用 bg-layer-2（比页面底高一档，浅/深主题都可见），border-l2 细边撑住轮廓；
    //    左下角留小圆角当"说话方向"，与用户气泡的右下小圆角对称。
    '[data-chat-flow] [data-chat-flow-kind="assistant-step"] {' +
      ' box-sizing: border-box;' +
      ' max-width: 88%;' +
      ' margin: 0 0 8px;' +
      ' padding: 12px 16px;' +
      ' background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.10));' +
      ' border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.26));' +
      ' border-radius: var(--dsw-radius-lg, 14px) var(--dsw-radius-lg, 14px) var(--dsw-radius-lg, 14px) 6px;' +
      ' }',
    // 2.1 同一条回复被拆成多步时贴紧，别变成一摞卡片
    '[data-chat-flow] [data-chat-flow-kind="assistant-step"] + [data-chat-flow-kind="assistant-step"] { margin-top: -2px; }',
    // 3. 用户气泡：引擎自带背景与对齐，只统一圆角，右下收小与助手气泡对称
    '[data-chat-flow] [class*="bubble"] { border-radius: var(--dsw-radius-lg, 14px) var(--dsw-radius-lg, 14px) 6px var(--dsw-radius-lg, 14px) !important; }',
    // 4. 输入条同款圆角；聚焦时才出描边（平时不抢视线）
    '[data-composer-card] { border-radius: var(--dsw-radius-lg, 14px); }',
    '[data-composer-card]:focus-within { border-color: var(--dsw-alias-border-l3, rgba(127,127,127,.45)); }',
    // 5. 过程里的工具卡万一没被上面覆盖到（引擎把节点提到顶层时），也收掉
    '[data-chat-flow] [data-chat-flow-key][data-chat-flow-kind="tool-call"],' +
      '[data-chat-flow] [data-chat-flow-key][data-chat-flow-kind="tool-result"] { display: none !important; }'
  ].join('\n');
  const BUBBLE_DIAG_JS = `(() => {
    const flow = document.querySelector('[data-chat-flow]');
    if (!flow) return '';
    const nodes = flow.querySelectorAll('[data-chat-flow-kind="turn-process"], [data-turn-process]');
    const ans = flow.querySelectorAll('[data-chat-flow-kind="assistant-step"]');
    const ok = nodes.length === 0 || Array.prototype.every.call(nodes, (e) => getComputedStyle(e).display === 'none');
    return '气泡 ' + ans.length + ' · 过程 ' + nodes.length + (nodes.length ? (ok ? ' 已隐藏 ✓' : ' 未隐藏 ✗') : '');
  })()`;
  // 钉住脚本（幂等：已装则不再重复装定时器；webview 内部重载后 window 重置，可重新注入）
  // pinTarget 支持「会话名」或「会话名数组」：多候选按顺序匹配——① 标题完全相等 ② 包含匹配，
  // **匹配时忽略大小写与空格**（兼容「oa系统运维」↔「<客户>oa系统运维」↔「<客户> OA 系统运维」）。
  // sessionTitle（可选）= 该会话的**完整真实标题**（从引擎会话索引里查到的原文），优先级最高、要求完全相等。
  // 每次注入都会刷新 window.__pinDiag（诊断），宿主面板会把结果写到标题行小字，便于排查。
  // 没写 pinTarget = 「不钉」（下面 clickItem 会直接什么都不做，交给用户自己选会话）。
  // 别再给缺省值塞历史默认「oa系统运维」：那会让主标签的「工作台」对话面板跑去找 OA 会话、
  // 甚至点到别的会话上去（2026-09-19 去掉这个默认值）。
  const rawPin = (meta && meta.pinTarget) || '';
  const pinTargets = (Array.isArray(rawPin) ? rawPin : [rawPin])
    .map(t => String(t == null ? '' : t).trim()).filter(Boolean);
  const PIN_TARGETS_JS = JSON.stringify(pinTargets);
  const PIN_SESSION_JS = JSON.stringify(String((meta && meta.sessionTitle) || '').trim());
  // ★会话 id = 身份校验（不再是"直达通道"）★ 2026-09-19 二次修正：
  //   场景 json 的 sessionId 是引擎真实 id（如 session-XXXXXXXX-…），面板拿它来**核对**
  //   「画面上这条会话是不是我要的那条」——因为会话行 DOM 里没有 id，只有标题，而本机真的
  //   存在过只差一个空格的孪生会话（`DSH 改造` / `DSH改造`），光凭标题会认错人。
  //   ⚠ 早先"写 dsh.sessions.current + reload 直达"的做法一度**删除**过（共用分区下两个面板互抢）；
  //     2026-09-19 三次定稿后**已按新前提重新启用**（一板一分区 ⇒ 各写各的键，见下方 ⓪）。
  //   ⚠ 早先"这些面板里侧栏压根不在 DOM 里、点行不可靠"的说法（2026-09-14）也已作废：
  //     2026-09-19 探针实测：侧栏会话行**加载后 1 秒内就在 DOM 里**（[role="treeitem"] 有 7~8 行），点行有效。
  const PIN_SESSION_ID_JS = JSON.stringify(String((meta && meta.sessionId) || '').trim());
  // 面板身份：分区现在是**一板一分区**（见 panelPartition 与 webview 处的说明），但"记住的会话标题"
  // 仍然按面板分键存 —— 面板重建、场景里换了会话 id 时它还要用，换分区不影响这个键的用途。
  const PANEL_KEY = String((meta && meta.id) || (meta && meta.scenario) || 'ai').replace(/[^A-Za-z0-9_-]/g, '') || 'ai';
  const PIN_PANEL_JS = JSON.stringify(PANEL_KEY);
  // 2026-12-02：程序开发面板（nativeSidebar）的会话由左侧列表决定（铁律 9），钉会话只负责
  //   「首次/没有存储时落到 json 绑的那条」，一旦分区里已有当前会话就放手，绝不按 json 往回拉。
  const PIN_NATIVE_JS = JSON.stringify(NATIVE_SIDE);
  // ★拖文件进对话窗口（2026-09-23 用户要求）：webview 内部页面收 drop，把文件路径插进输入框
  //   （只插入、不自动发送，用户手动回车）。幂等：window.__kunDropGen 装过一次就不再装；
  //   webview 内部真重载时 window 重置 ⇒ 按新页面重新装一遍。
  //   路径链：guest 页面的 webUtils（引擎一般没暴露）→ File.path（老 Electron）→ text/uri-list / text/plain 兜底
  //   （系统文件拖拽 / 素材管理窗口 startDrag 拖回，dataTransfer 里都带 uri-list，能稳定拿到完整路径）。
  //   输入框 = 引擎 Composer 的 contenteditable（data-composer-input，Lexical 宿主），用 execCommand 插入
  //   会触发标准 InputEvent，Lexical 正常感知（只插文本、不拼文件名以外的任何东西）。
  const HARNESS_DROP_JS = `(() => {
    const GEN = 'kun-drop-v1';
    if (window.__kunDropGen === GEN) return;
    window.__kunDropGen = GEN;
    document.addEventListener('dragover', (ev) => {
      if (!ev.dataTransfer) return;
      try { ev.preventDefault(); } catch (e) { wbWarn(e) }
    });
    document.addEventListener('drop', (ev) => {
      if (!ev.dataTransfer) return;
      try { ev.preventDefault(); } catch (e) { wbWarn(e) }
      try { ev.stopPropagation(); } catch (e) { wbWarn(e) }
      const paths = [];
      const files = ev.dataTransfer.files || [];
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        let p = '';
        try { if (window.webUtils && window.webUtils.getPathForFile) p = window.webUtils.getPathForFile(f); } catch (e) { wbWarn(e) }
        if (!p) p = (f && f.path) || '';
        if (p) paths.push(p);
      }
      if (!paths.length) {
        let raw = '';
        try { raw = ev.dataTransfer.getData('text/uri-list') || ev.dataTransfer.getData('text/plain') || ''; } catch (e) { wbWarn(e) }
        String(raw).split(/\\r?\\n/).forEach((line) => {
          const s = line.trim();
          if (!s) return;
          let p = s;
          if (/^file:\\/\\//i.test(s)) {
            try { p = decodeURIComponent(s.replace(/^file:\\/\\//i, '').replace(/^\\/([A-Za-z]:)/, '$1').replace(/\\//g, '\\\\')); } catch (e) { wbWarn(e) }
          }
          if (p) paths.push(p);
        });
      }
      if (!paths.length) return;
      const el = document.querySelector('[data-composer-input]');
      if (!el) return;
      el.focus();
      try { document.execCommand('insertText', false, paths.join('\\n')); } catch (e) { wbWarn(e) }
    });
  })()`;
  const HARNESS_PIN_JS = `(() => {
    // 会话条切换（2026-11-13）：运行时覆盖层优先 —— 面板写 sessionStorage 后重载本 webview，
    // 新注入的这份脚本就按新会话钉；场景配置（json）不动，切场景回来仍回主会话。
    const OVR = (() => { try { return JSON.parse(sessionStorage.getItem('app_pin_override') || 'null'); } catch (e) { return null; } })();
    const TARGETS = (OVR && OVR.id) ? [String(OVR.title || '')].filter(Boolean) : ${PIN_TARGETS_JS};
    const SESSION_TITLE = (OVR && OVR.id) ? String(OVR.title || '') : ${PIN_SESSION_JS};
    const RAW_ID = (OVR && OVR.id) ? String(OVR.id) : ${PIN_SESSION_ID_JS};
    // 2026-12-02：安装包首启的场景 json 会写占位符「__待填__」（等 create-session 回填），它不是引擎 id。
    //   当成"没有 id"走标题兜底，绝不能把它写进 dsh.sessions.current（写进去面板就停在空白/新建页）。
    const SESSION_ID = /^session-[0-9a-z-]+$/i.test(RAW_ID) ? RAW_ID : '';
    const PANEL = ${PIN_PANEL_JS};
    const NATIVE_SIDE = ${PIN_NATIVE_JS};
    // ⚠ 侧栏真实 DOM 结构（依据引擎源码 packages/client/ui-workspace/src/client/rows/Rows.tsx）：
    //   · 会话行  = div[role="treeitem"][aria-selected]，**带 data-row-key="session:<完整 id>"**
    //     （Rows.tsx:657；2026-12-02 复核当前构建）。标题在 <span class*="title"> 里，行内还有
    //     状态点/相对时间/菜单按钮（整行 textContent 带着"3天前"尾巴，不能整行做相等判断）。
    //   · 分组头  = div[role="treeitem"][aria-expanded]（项目/工作区分组，点了只展开分组、不换会话）。
    //   因此：① 有 sessionId 时**只用 data-row-key 精确认人**，不再按标题模糊匹配 ——
    //     人格场景所有会话都以「胡闹的大肥鱼」开头（对话 / 私聊 / 群聊 / 记忆…），前缀匹配必然认错；
    //   ② 只有没有 id 的老配置才退回标题匹配；③ 分组头只用来展开分组，永不点。
    // ⚠ 键里带上本面板"当前的钉会话配置"：改了场景（换会话 / 删掉绑定）就一定换键 ⇒
    //   旧记忆立刻失效。否则会出现"场景 json 里已经删了 id，面板还按记住的标题去点旧会话"的鬼绑定。
    const PIN_SIG = (SESSION_ID || SESSION_TITLE || (TARGETS || []).join('|') || 'none');
    const BIND_KEY = 'app_pin_bind_v2:' + PANEL + ':' + PIN_SIG;
    // ★幂等守卫（2026-09-19 三次定稿补）★：宿主每 5 秒会"轻量重注入"一次本脚本（好让 webview 内部
    //   重载后钉住仍生效），而下面装的是 setInterval ⇒ 每次注入都新装一轮，几分钟就能攒出几十个 4 秒循环，
    //   表现为面板状态小字周期性乱跳、空转扫 DOM（用户实感「每隔一会跳一下」）。
    //   同一份配置（GEN 里含面板名 + 钉会话签名）只装一次；重复注入只做一次轻量 tick（点一次 + 刷诊断）。
    //   webview 内部真重载时 window 重置 ⇒ GEN 自然失效 ⇒ 重新按新页面装一遍，语义不变。
    const GEN = 'pin_v3:' + BIND_KEY;
    if (window.__pinGen === GEN) { try { window.__pinTick && window.__pinTick(); } catch (e) { wbWarn(e) } return; }
    // 绑定 = 本面板上次钉成功的那条会话行的**精确标题**（DOM 里拿不到会话 id，标题就是最可靠的钥匙）；
    // 键名带面板 id，所以多个 AI 面板共用同一个浏览器分区也不会互相串。
    const readBind = () => { try { const s = localStorage.getItem(BIND_KEY); return s ? JSON.parse(s) : null; } catch (e) { return null; } };
    const saveBind = (title) => {
      try { if (title) localStorage.setItem(BIND_KEY, JSON.stringify({ title: String(title) })); } catch (e) { wbWarn(e) }
    };
    // ── localStorage['dsh.sessions.current'] 的读写（引擎用它记住"上次会话"）──
    // ★2026-09-19 三次定稿：写键 + reload 的"直达通道"**已按新前提重新启用**（见下方 ⓪）。
    //   前提变了：每个带 sessionId 的面板现在有**自己的分区**，本面板写的键只有本面板读得到，
    //   所以不会再出现"共用分区时代"的 8 秒级互抢 ⇒ 这条通道是本面板的首选钉法。
    //   （readSel 也重新可以当"本面板状态"用：它现在就是本面板自己分区里的值。）
    const SEL_KEY = 'dsh.sessions.current';
    const readSel = () => { try { return JSON.parse(localStorage.getItem(SEL_KEY) || 'null'); } catch (e) { return null; } };
    const writeSel = (id) => {
      try {
        const cur = readSel() || {};
        localStorage.setItem(SEL_KEY, JSON.stringify(Object.assign({}, cur, { sessionId: String(id) })));
        return true;
      } catch (e) { return false; }
    };
    // ── 会话行身份（2026-12-02 修「重启后主会话换人」）──
    //   引擎会话行自带 data-row-key="session:<完整 id>"；有 id 就按 id 认人，标题只用于显示。
    //   旧的「按标题 / 候选名前缀认人」在人称场景里必然错：所有会话都叫「胡闹的大肥鱼 · …」。
    const rowIdOf = (el) => {
      try {
        let n = el;
        for (let i = 0; n && i < 5; i++, n = n.parentElement) {
          const k = n.getAttribute && n.getAttribute('data-row-key');
          if (k && String(k).indexOf('session:') === 0) return String(k).slice(8);
        }
      } catch (e) { wbWarn(e) }
      return '';
    };
    const selectedRowId = () => {
      try {
        const r = document.querySelector('[role="treeitem"][data-row-key^="session:"][aria-selected="true"]');
        return rowIdOf(r);
      } catch (e) { return ''; }
    };
    const rowById = (id) => {
      try {
        const list = document.querySelectorAll('[role="treeitem"][data-row-key^="session:"]');
        for (let i = 0; i < list.length; i++) if (rowIdOf(list[i]) === String(id)) return list[i];
      } catch (e) { wbWarn(e) }
      return null;
    };
    // 重载次数记在 sessionStorage（**跨 reload 存活**，localStorage 会被应用改写、不适合计数）
    const RELOAD_KEY = 'app_pin_reloads';
    const readReloads = () => { try { return Number(sessionStorage.getItem(RELOAD_KEY) || 0) || 0; } catch (e) { return 0; } };
    const bumpReloads = () => { try { sessionStorage.setItem(RELOAD_KEY, String(readReloads() + 1)); } catch (e) { wbWarn(e) } };
    const clearReloads = () => { try { sessionStorage.removeItem(RELOAD_KEY); } catch (e) { wbWarn(e) } };
    // ★ 节流时间戳也必须跨 reload 存活（2026-09-19 修）：原先记在 window.__pinReloadAt 上，
    //   reload 之后归零 ⇒ "两次之间至少隔 8 秒"实际失效 ⇒ 一个场景挂两个 AI 面板时，两边会
    //   连续互抢同一个当前会话键，抢输的一方重载次数很快用光，最终停在"选择工作区开始"的
    //   新建会话页（症状：切过来偶尔就是新画面）。
    const RELOAD_AT_KEY = 'app_pin_reload_at';
    const readReloadAt = () => { try { return Number(sessionStorage.getItem(RELOAD_AT_KEY) || 0) || 0; } catch (e) { return 0; } };
    const markReloadAt = () => { try { sessionStorage.setItem(RELOAD_AT_KEY, String(Date.now())); } catch (e) { wbWarn(e) } };
    // ── 跨面板「改键 + 重载」令牌：**一板一分区之后已无必要**，代码保留仅作诊断（refreshDiag 会显示它）。
    //    历史：共用分区（主窗口 persist:harness）里 dsh.sessions.current 只有一个值，同一时刻只允许
    //    一个面板改它，才需要这个令牌；现在各面板写各面板分区里的键 ⇒ 令牌恒为空、claimFree() 恒真。
    const CLAIM_KEY = 'app_pin_claim_v1';
    const CLAIM_TTL = 20000;
    const readClaim = () => { try { return JSON.parse(localStorage.getItem(CLAIM_KEY) || 'null'); } catch (e) { return null; } };
    const claimFree = () => {
      const c = readClaim();
      if (!c || !c.panel) return true;
      if (String(c.panel) === String(PANEL)) return true;
      return (Date.now() - Number(c.at || 0)) > CLAIM_TTL;
    };
    const takeClaim = () => { try { localStorage.setItem(CLAIM_KEY, JSON.stringify({ panel: String(PANEL), at: Date.now() })); } catch (e) { wbWarn(e) } };
    const dropClaim = () => {
      try { const c = readClaim(); if (c && String(c.panel) === String(PANEL)) localStorage.removeItem(CLAIM_KEY); } catch (e) { wbWarn(e) }
    };
    // 重载预算（只在本面板**自己分区**的 sessionStorage 里计数，不会被对侧清零）：
    // 前 3 次间隔 ≥8 秒（正常情况下第一次就到位），第 4~5 次转慢车道 ≥25 秒（目标 id 失效时别狂刷），
    // 用完就只走 ① 点侧栏会话行，不会再无休止重载。
    const RELOAD_MAX = 5;
    const reloadGap = () => (readReloads() >= 3 ? 25000 : 8000);
    // ⚠ 归一化**必须保留空格**（只把连续空白压成一个空格）：2026-09-19 实测本机存在"长得一样"的孪生会话
    //   （「DSH 改造」与「DSH改造」、「GUI 页面改造」与「GUI页面改造」），早先这里把空白**全部删掉**（只留字母），
    //   全删了 ⇒ 孪生会话的标题**完全相等** ⇒ 面板把"另一个几乎空白的同名会话"当成目标、还报"✓ 已钉绑定"
    //   ⇒ 用户看到的就是"切过来是空的新画面"（而存储里指向的确实是另一个会话 id）。
    const norm = (x) => String(x == null ? '' : x).toLowerCase().replace(/\\s+/g, ' ').trim();
    // ⚠ 教训（2026-09-14 当天踩过一次，别再犯）：**不要把搜索范围限制在某个"看起来像侧栏"的容器里**。
    //   实测 [data-side="sidebar"] 挂在拖拽手柄上、不是会话列表容器 → 限定范围后候选恒为空 →
    //   一个会话都点不到，面板就停在"新会话/欢迎页"（表现为"每个场景都切不进去"）。
    //   正确做法：全文档找，但 ① 排除聊天内容区（避免点到聊天记录里的同名字样）
    //            ② 绝不点分组头（[aria-expanded]，点了只展开分组）③ 会话行优先。
    const inChat = (e) => {
      try { return !!(e.closest && e.closest('[data-chat-flow],[data-phase]')); } catch (err) { return false; }
    };
    const clickTarget = (e) => (e.closest && e.closest('button,[role="button"],[role="option"],[role="treeitem"],a,li,[aria-selected]')) || e;
    const isRowLike = (e) => !!(e.closest && e.closest('[aria-selected],[data-session-id]'));
    const isGroupHead = (e) => {
      try { return !!(e.hasAttribute && e.hasAttribute('aria-expanded')); } catch (err) { return false; }
    };
    // 元素文本：会话行优先取行内标题节点（整行文本带"3天前"尾巴），其余用自身文本
    const readText = (e) => {
      try {
        if (e.querySelector) {
          const t = e.querySelector('[class*="title"]');
          if (t && t.textContent && t.textContent.trim()) return t.textContent.trim();
        }
      } catch (err) { wbWarn(err) }
      return String((e && e.textContent) || '').replace(/\\s+/g, ' ').trim();
    };
    // 一行会话的"标题文本"（给诊断/记忆用）：标题节点 ＞ 按钮 aria-label 里的「标题」＞ 整行文本
    const rowTitle = (row) => {
      try {
        if (!row) return '';
        const t = row.querySelector ? row.querySelector('[class*="title"]') : null;
        if (t && t.textContent && t.textContent.trim()) return t.textContent.trim();
        const b = row.querySelector ? row.querySelector('[aria-label]') : null;
        if (b) {
          const m = String(b.getAttribute('aria-label') || '').match(/[「『"“]([^」』"”]{1,80})[」』"”]/);
          if (m && m[1].trim()) return m[1].trim();
        }
        return String(row.textContent || '').replace(/\\s+/g, ' ').trim();
      } catch (e) { return ''; }
    };
    // 页面标题 =「<会话名> — DSH 本地构建」/「<会话名> — DeepSeek Harness」：去掉后缀就是会话名（应用自己写的，最权威）
    // ⚠ 本行在模板字符串里：正则的反斜杠必须写两个（写一个会被模板吃掉，guest 侧拿到的是残缺正则 —— 2026-11-17 修）
    const stripSuffix = (s) => String(s == null ? '' : s).replace(/\\s*[—–\\-]\\s*(?:DSH|DeepSeek Harness).*$/i, '').trim();
    // 纯页签名（聊天区顶栏里第一个文本常常只是页签名"对话"），不能当成会话名
    const isTabLabel = (s) => /^(对话|chat|新视图|new view)$/i.test(String(s || '').trim());
    // 当前**已打开**的会话名。⚠ 顺序很重要（2026-09-14 修）：
    //   ① document.title —— 应用把会话名写在这里，最可靠（日志实证："<客户>oa系统运维 — DSH 本地构建"）
    //   ② 侧栏高亮行标题（侧栏多半没渲染，聊胜于无）
    //   ③ 聊天区顶栏文字 —— **放最后**：顶栏第一个文本往往是页签名「对话」，优先用它就会误报
    //      "未切到 · 对话"（状态小字显示错误，功能其实是好的）。
    // 都读不到时返回 ''（例如停在"新会话/欢迎页"）。
    const titleOf = () => {
      const dt = stripSuffix(document.title);
      if (dt && dt !== 'DSH 本地构建' && dt !== 'DeepSeek Harness') return dt;
      try {
        const sel = document.querySelector('[aria-selected="true"]');
        const st = rowTitle(sel);
        if (st && st.length <= 60 && !isTabLabel(st)) return st;
      } catch (e) { wbWarn(e) }
      try {
        const h = document.querySelector('[data-phase] > header');
        const ht = h ? String(h.textContent || '').replace(/\\s+/g, ' ').trim() : '';
        if (ht && ht.length <= 60 && !isTabLabel(ht)) return ht;
      } catch (e) { wbWarn(e) }
      return '';
    };
    // 这个会话名是从哪儿读来的（只用于诊断显示，便于判断状态小字是否可信）
    const titleSrc = () => {
      const dt = stripSuffix(document.title);
      if (dt && dt !== 'DSH 本地构建') return '页面标题';
      try {
        const st = rowTitle(document.querySelector('[aria-selected="true"]'));
        if (st && st.length <= 60 && !isTabLabel(st)) return '侧栏高亮行';
      } catch (e) { wbWarn(e) }
      try {
        const h = document.querySelector('[data-phase] > header');
        const ht = h ? String(h.textContent || '').replace(/\\s+/g, ' ').trim() : '';
        if (ht && ht.length <= 60 && !isTabLabel(ht)) return '聊天区顶栏';
      } catch (e) { wbWarn(e) }
      return '读不到';
    };
    // 目标清单（绑定标题 ＞ 指定标题 ＞ 候选名）—— 快路径与全扫描共用一份，避免各算一遍。
    // 2026-12-02：有 sessionId 时**不许**再退回候选名前缀（人格场景所有会话都带同一个前缀）；
    //   绑定标题也只在它等于场景里的完整标题时才作数 —— 旧版按前缀钉错过，可能把
    //   「胡闹的大肥鱼 · 私聊 …」记成绑定，不能让它反过来劫持主会话。
    const wantList = () => {
      const bind = readBind();
      const want = [];
      const bindOk = !!(bind && bind.title
        && (!SESSION_ID || !SESSION_TITLE || norm(bind.title) === norm(SESSION_TITLE)));
      if (bindOk) want.push({ n: norm(bind.title), by: '绑定标题:' + bind.title, exactOnly: true });
      if (SESSION_TITLE) want.push({ n: norm(SESSION_TITLE), by: '指定标题:' + SESSION_TITLE, exactOnly: true });
      if (!SESSION_ID) {
        for (let ti = 0; ti < TARGETS.length; ti++) want.push({ n: norm(TARGETS[ti]), by: '候选名:' + TARGETS[ti], exactOnly: false });
      }
      return want;
    };
    const findBest = (relaxed) => {
      // 2026-12-02：有会话 id 就只按 data-row-key 找行 —— 不碰标题、不碰候选名，
      //   否则会点到同前缀的别的会话（这是「重启后主会话换人」的直接原因之一）。
      if (SESSION_ID) {
        const byId = rowById(SESSION_ID);
        return byId ? { el: byId, by: '会话 id' } : null;
      }
      // ★2026-11-20 快路径★：会话行（[aria-selected]/[data-session-id]/treeitem）通常只有几十个，
      //   先在行里精确找；命中就直接返回，不再扫全文档（以前每次都把 div/span 全捞一遍，聊天长了就卡）。
      try {
        const rows = document.querySelectorAll('[aria-selected],[data-session-id],[role="treeitem"]');
        if (rows.length) {
          const want = wantList();
          for (let w = 0; w < want.length; w++) {
            const W = want[w];
            if (!W.n) continue;
            let best = null, bestKey = Infinity;
            for (let i = 0; i < rows.length; i++) {
              const e = rows[i];
              if (isGroupHead(e)) continue;               // 分组头只展开，不当作会话
              const raw = rowTitle(e);
              if (!raw || raw.length > 160) continue;
              const n = norm(raw);
              if (!n) continue;
              const exact = (n === W.n);
              if (!exact) {
                if (W.exactOnly) continue;
                if (n.indexOf(W.n) < 0 || n.length > 240) continue;
              }
              const key = (exact ? 0 : 1e5) + n.length;
              if (key < bestKey) { bestKey = key; best = { el: e, by: (exact ? '完全相等 · ' : '包含 · ') + W.by }; }
            }
            if (best) return best;
          }
        }
      } catch (e) { window.__pinErr = e; }
      // 全文档候选（排除聊天内容区；含"可点/可读"的常见节点）
      // relaxed=true 时不再排除聊天区：只在"严格找一遍没找到"时才用，保证绝不出现"一个都找不到"
      let all;
      try {
        all = document.querySelectorAll('div,button,span,a,li,p,[role="option"],[role="button"],[role="treeitem"],[aria-selected],[data-session-id]');
      } catch (e) { return null; }
      const cand = [];
      for (let i = 0; i < all.length; i++) {
        const e = all[i];
        try {
          const rowLike = isRowLike(e) || isRowLike(clickTarget(e));
          if (!relaxed && !rowLike && inChat(e)) continue;   // 聊天内容区：默认不点
          const raw = readText(e);
          if (!raw || raw.length > 160) continue;
          const n = norm(raw);
          if (!n) continue;
          const target = clickTarget(e);
          if (isGroupHead(target)) continue;            // 分组头：只用于展开分组，不当作会话
          cand.push({ el: e, t: raw, n: n, rank: rowLike ? 0 : 1 });
        } catch (err) { wbWarn(err) }
      }
      if (!cand.length) return null;
      // ① 绑定标题 → ② 场景指定标题 → ③ 候选名；同一目标里"会话行优先、完全相等优先、文本越短越像行"
      const want = wantList();
      for (let w = 0; w < want.length; w++) {
        const W = want[w];
        if (!W.n) continue;
        let best = null, bestKey = Infinity;
        for (let i = 0; i < cand.length; i++) {
          const c = cand[i];
          const exact = (c.n === W.n);
          if (!exact) {
            if (W.exactOnly) continue;
            if (c.n.indexOf(W.n) < 0 || c.n.length > 240) continue;
          }
          const key = c.rank * 1e6 + (exact ? 0 : 1e5) + c.n.length;
          if (key < bestKey) { bestKey = key; best = c; }
        }
        if (best) return { el: best.el, by: (best.n === W.n ? '完全相等 · ' : '包含 · ') + W.by };
      }
      return null;
    };
    const brief = (e) => String((e && (rowTitle(e) || e.textContent)) || '').replace(/\\s+/g, ' ').trim().slice(0, 36);
    const listCands = () => {
      const seen = {}, out = [];
      try {
        // 只列会话行（诊断用）—— 以前把 div/li/button 也全捞一遍，纯展示信息不值这个扫描成本
        const els = document.querySelectorAll('[aria-selected],[data-session-id],[role="treeitem"]');
        for (let i = 0; i < els.length && out.length < 12; i++) {
          const e = els[i];
          if (inChat(e)) continue;
          if (isGroupHead(e)) continue;
          const t = rowTitle(e);
          if (!t || t.length > 40) continue;
          if (seen[t]) continue;
          seen[t] = 1; out.push(t);
        }
      } catch (err) { wbWarn(err) }
      return out;
    };
    // ★2026-11-20 诊断降耗★：这个函数以前每 4 秒跑一次，每次：全文档 findBest ×2 + innerText 两次
    //   （innerText 会强制整页同步重排）+ listCands 全扫描。现在：
    //   ① 已在目标会话上就不再 findBest；② 空会话/选工作区判断只在"没有聊天流"时用 textContent；
    //   ③ 候选列表 20 秒最多算一次；④ 整体 2 秒最多刷新一次（force 例外）。
    const refreshDiag = (hit, force) => {
      if (!force && Date.now() - (window.__pinDiagAt || 0) < 2000) return;
      window.__pinDiagAt = Date.now();
      const tNow = norm(titleOf());
      const bindNow = readBind();
      const hasFlowNow = (() => { try { return !!document.querySelector('[data-chat-flow],[data-phase]'); } catch (e) { return false; } })();
      const heroText = hasFlowNow ? '' : String((document.body && document.body.textContent) || '');
      const welcomeNow = heroText.indexOf('探索未至之境') >= 0 || heroText.indexOf('选择一个工作区开始') >= 0;
      // 有 sessionId 时"已钉住"只看 id；标题/候选名不再作数（人格场景所有会话同前缀，前缀匹配会误判）。
      const looksPinned = SESSION_ID
        ? (() => {
            const sid = selectedRowId();
            if (sid) return sid === String(SESSION_ID);
            const s0 = (() => { try { return readSel(); } catch (e) { return null; } })();
            return !!(s0 && s0.sessionId && String(s0.sessionId) === String(SESSION_ID)
              && (hasFlowNow || !welcomeNow || (SESSION_TITLE && tNow === norm(SESSION_TITLE))));
          })()
        : (!!tNow && (
            (bindNow && bindNow.title && tNow === norm(bindNow.title)) ||
            (SESSION_TITLE && tNow === norm(SESSION_TITLE)) ||
            (TARGETS || []).some(function (x) { const n = norm(x); return n && tNow.indexOf(n) >= 0; })
          ));
      const h = hit || (looksPinned ? null : (findBest(false) || findBest(true)));
      if (!looksPinned && Date.now() - (window.__pinCandsAt || 0) > 20000) {
        window.__pinCandsAt = Date.now();
        window.__pinCands = listCands();
      }
      window.__pinDiag = {
        targets: TARGETS,
        sessionTitle: SESSION_TITLE,
        sessionId: SESSION_ID,
        stored: (() => { const s = readSel(); return (s && s.sessionId) ? String(s.sessionId) : ''; })(),
        // 2026-11-17：换会话后新会话是 0 轮空会话，引擎把它画成 hero 页；
        //   宿主据此把"已绑定的空会话"认成正常态，别误报「未切到」。
        //   两个旗标分开：hero=「探索未至之境」；locked=输入框被锁成「选择一个工作区开始」。
        blankPage: heroText.indexOf('探索未至之境') >= 0,
        lockedPicker: heroText.indexOf('选择一个工作区开始') >= 0,
        // 2026-11-12：guest 写对了键但没法自己重载（侧栏隐藏、点不到行）⇒ 留信号让宿主重载
        needReloadAt: (window.__pinNeedHostReloadAt || 0),
        // 2026-11-12（P0）：引擎到底把「当前会话」存哪个键 —— 不一致时把这几个键名记进 server.log
        lsKeys: (() => { try { return Object.keys(localStorage).filter(function (k) { return /session|current|active/i.test(k); }).slice(0, 12); } catch (e) { return []; } })(),
        reloads: readReloads(),
        reloadMax: RELOAD_MAX,
        claim: (() => {
          const c = readClaim();
          return c ? (String(c.panel) + ' · ' + Math.round((Date.now() - Number(c.at || 0)) / 1000) + ' 秒前') : '';
        })(),
        claimFree: claimFree(),
        title: titleOf(),
        titleSrc: titleSrc(),
        matched: h ? brief(h.el) : '',
        by: h ? h.by : '',
        bound: bindNow,
        rows: (() => { try { return document.querySelectorAll('[aria-selected],[data-session-id],[role="treeitem"]').length; } catch (e) { return -1; } })(),
        clicked: !!window.__pinClickedAt,
        clickedAt: window.__pinClickedAt || 0,
        // 2026-12-01：钉住过一次就放手（用户之后在引擎左侧列表自己切会话）
        // 2026-12-02：只对 nativeSidebar 面板生效；普通 AI 面板恒 false（持续盯住）。
        free: !!pinDone,
        nativeSide: NATIVE_SIDE,
        cands: window.__pinCands || []
      };
    };
    refreshDiag(null);
    // 用渲染层独立标记（不能复用 __pinSet：主进程注入会先设它，会把这里的新逻辑顶掉）
    if (window.__pinSetR) return;
    window.__pinSetR = true;
    // 双保险：顺手占住 main.js 旧版脚本的标记位，让那份"扫全文档模糊点击"的老逻辑直接 return
    try { window.__pinSet = true; } catch (e) { wbWarn(e) }
    let last = 0;
    const reveal = (el) => {
      const hidden = [];
      let n = el.parentElement;
      while (n) {
        if (n.style && n.style.display === 'none') { hidden.push(n); n.style.display = ''; }
        n = n.parentElement;
      }
      return hidden;
    };
    const fire = (el) => {
      const o = { bubbles: true, cancelable: true, view: window };
      try { el.dispatchEvent(new PointerEvent('pointerdown', o)); } catch (_) { wbWarn(_) }
      try { el.dispatchEvent(new MouseEvent('mousedown', o)); } catch (_) { wbWarn(_) }
      try { el.dispatchEvent(new PointerEvent('pointerup', o)); } catch (_) { wbWarn(_) }
      try { el.dispatchEvent(new MouseEvent('mouseup', o)); } catch (_) { wbWarn(_) }
      try { el.dispatchEvent(new MouseEvent('click', o)); } catch (_) { wbWarn(_) }
    };
    const doClick = (hit) => {
      const c = hit.el.closest('button,[role="button"],[role="option"],[role="treeitem"],a,li') || hit.el;
      const hidden = reveal(c);
      fire(c);
      last = Date.now();
      window.__pinClickedAt = last;
      window.__pinLastHitTitle = rowTitle(c) || rowTitle(hit.el) || '';
      refreshDiag({ el: c, by: hit.by }, true);
      hidden.forEach(function (h) { h.style.display = 'none'; });
    };
    // 兜底：会话列表若被折叠/隐藏，虚拟列表可能因容器 0 尺寸而不渲染任何列表项（DOM 里找不到）
    // 处理：临时注入样式强制显示侧栏 → 等 React 渲染 → 点击 → 立刻恢复隐藏（用户看不到闪动）。
    // ⚠ 这条规则是实测有效的版本（display:flex + min-width:0）。上一版改成 position:fixed/visibility:hidden
    //   后虚拟列表不再渲染列表项 → 反而"一个会话都切不进去"，已回退，别再改。
    let forceTimes = 0, forceStyle = null;
    const forceShow = () => {
      if (forceStyle) return;
      try {
        forceStyle = document.createElement('style');
        forceStyle.textContent = '[data-side="sidebar"]{display:flex!important;min-width:0!important}';
        document.head.appendChild(forceStyle);
      } catch (e) { forceStyle = null; }
    };
    const forceHide = () => { try { if (forceStyle) { forceStyle.remove(); } } catch (e) { wbWarn(e) } forceStyle = null; };
    // 是否已经钉住：**有 sessionId 时只认 id**（选中行 data-row-key / 本分区存储），标题不再算数；
    //   2026-12-02 修：旧逻辑把候选名当"包含"匹配，而人格场景所有会话都叫「胡闹的大肥鱼 · …」
    //   ⇒ 面板停在私聊/群聊/旧对话上也会被当成"已钉住"，然后 pinDone 一锁，重启后看起来就像绑定自己换了。
    //   没有 id 的老配置才退回标题：绑定标题 / 指定标题完全相等，候选名才允许包含。
    // 画面证据：标题对 ≠ 画面已打开。2026-09-19 探针实测（全新分区 + 只写当前会话键）：
    //   document.title 已经是目标会话名、存储里也指向目标，但**画面仍是「探索未至之境 / 选择一个工作区开始」**
    //   （路由停在 / 没进会话）⇒ 旧判据会认为"已钉住"从而**永不修复**。所以必须再要一条画面证据。
    const hasFlow = () => { try { return !!document.querySelector('[data-chat-flow],[data-phase]'); } catch (e) { return false; } };
    const welcomeish = () => {
      try {
        // innerText 会强制整页同步重排（聊天页上很贵）⇒ 改用 textContent；本函数只在没有聊天流时才会被调用
        const b = (document.body && document.body.textContent) || '';
        return b.indexOf('探索未至之境') >= 0 || b.indexOf('选择一个工作区开始') >= 0;
      } catch (e) { return false; }
    };
    const titlePinned = () => {
      if (SESSION_ID) {
        const sid = selectedRowId();
        if (sid) return sid === String(SESSION_ID);
        // 侧栏没渲染（隐藏 / 虚拟列表）时退回本分区存储；仍要求画面不是欢迎页
        const stored = (() => { try { const s = readSel(); return (s && s.sessionId) ? String(s.sessionId) : ''; } catch (e) { return ''; } })();
        if (stored && stored === String(SESSION_ID)) {
          if (hasFlow() || !welcomeish()) return true;
          // 0 轮空会话在引擎里就是 hero 页（「探索未至之境」）：存储对、标题也对 ⇒ 正常态，
          //   不能再判"没钉上"去反复点行 / 重载。标题读不到时才交回下一轮。
          return !!(SESSION_TITLE && norm(titleOf()) === norm(SESSION_TITLE));
        }
        return false;
      }
      const t = norm(titleOf());
      if (!t) return false;
      let ok = false;
      const bind = readBind();
      if (bind && bind.title && t === norm(bind.title)) ok = true;
      if (!ok && SESSION_TITLE && t === norm(SESSION_TITLE)) ok = true;
      if (!ok) {
        for (let i = 0; i < TARGETS.length; i++) {
          const T = norm(TARGETS[i]);
          if (T && t.indexOf(T) >= 0) { ok = true; break; }
        }
      }
      if (!ok) return false;
      // 标题对上之后再看一眼画面：没有对话流、且还在欢迎/选工作区页 ⇒ 不算钉住（交给侧栏点击那条路）
      if (!hasFlow() && welcomeish()) return false;
      return true;
    };
    // 侧栏只渲染「当前会话所属工作区分组」的行，其他分组的行不在 DOM 里 →
    // 必须先把折叠的分组展开，目标会话行才会出现（这是「切场景钉不住」的根因）
    let expandedByUs = [];
    const collapsedGroups = () => {
      const out = [];
      const gs = document.querySelectorAll('[role="treeitem"][aria-expanded]');
      for (let i = 0; i < gs.length; i++) {
        if (gs[i].getAttribute('aria-expanded') === 'false' && expandedByUs.indexOf(gs[i]) < 0) out.push(gs[i]);
      }
      return out;
    };
    let tries = 0;
    // 2026-12-01（原生侧栏放开）：钉上过一次就放手 —— 之后用户用左侧会话列表自己切，
    //   不能再被脚本拉回 json 绑的那条（只有页面重载 / 换绑会话才会重新钉）。
    // 2026-12-02：这条「放手」只给 nativeSidebar 面板（程序开发）。普通 AI 面板的侧栏是藏起来的、
    //   用户根本没处切；它一旦被引擎/脚本带到别的会话，必须继续盯住并纠回来。
    let pinDone = false;
    const clickItem = () => {
      if (pinDone) return;
      // 隐藏场景（缓存里没在看的 stage）不折腾：钉会话只对看得见的面板有意义
      if (window.__kunActive === false) return;
      // 程序开发面板（nativeSidebar）：分区里已有当前会话就认它 —— 用户在左侧列表切到哪条就是哪条，
      //   不再按场景 json 往回拉（铁律 9：会话带项目走；json 只是没存储时的初始值）。
      if (NATIVE_SIDE) {
        const s0 = (() => { try { return readSel(); } catch (e) { return null; } })();
        if (s0 && s0.sessionId) {
          if (!pinDone) { pinDone = true; refreshDiag(null); }
          return;
        }
      }
      // 1. 用户正在本面板输入时不碰侧栏：下面的 doClick 是合成 pointerdown/mousedown/click
      //    （14486-14490），会把焦点从输入框挪走 —— 表现就是「打着字突然断」。2026-11-12 加。
      const ae = document.activeElement;
      if (ae && (ae.isContentEditable || /^(INPUT|TEXTAREA)$/.test(ae.tagName || '')
        || (ae.closest && ae.closest('[data-composer]')))) { refreshDiag(null); return; }
      // 解绑状态（场景里没给 id / 标题 / 候选名，也没有记住的绑定）→ 什么都不做：
      // 不点侧栏、不展开分组、不强制显隐，面板就停在当前会话，由用户自己选。
      if (!SESSION_ID && !SESSION_TITLE && !(TARGETS && TARGETS.length)) {
        const bU = readBind();
        if (!bU || !bU.title) { refreshDiag(null); return; }
      }
      // 「已钉住」只看**本面板画面**这一条证据（2026-09-19 三次定稿）。
      //   ⚠ 判"成没成"不能用存储值：一板一分区之后 dsh.sessions.current 确实是本面板自己的了，
      //   但"键写对了"不等于"应用已经切过去"（reload 尚未发生时两者必然不一致）⇒ 画面才是唯一判据。
      //   标题证据本身也有死角（应用停在空会话/欢迎页时 document.title 可能还没改），所以 titlePinned() 里
      //   额外要求「有对话流」或「不在欢迎页」——两条合起来才判到位。
      //   下面这个存储值只用于状态小字；写键之前要跟它比一次（见 ⓪）。
      const storedNow = (() => { try { const s = readSel(); return (s && s.sessionId) ? String(s.sessionId) : ''; } catch (e) { return ''; } })();
      if (titlePinned()) {            // 已在这个会话上 → 不再点击、不再折腾侧栏
        if (NATIVE_SIDE) pinDone = true;   // 只有原生侧栏面板才放手；普通面板继续盯住
        // 只在「当前标题 = 场景完整标题」时记绑定；有 id 时绝不把别的会话标题记成绑定
        // （旧版前缀匹配把「胡闹的大肥鱼 · 私聊 …」记进来过，会反过来劫持主会话）。
        try {
          const b0 = readBind();
          const cur = (titleOf() || '').trim();
          const remember = (!SESSION_ID || (SESSION_TITLE && norm(cur) === norm(SESSION_TITLE))) ? cur : '';
          if (remember && (!b0 || b0.title !== remember)) saveBind(remember);
        } catch (e) { wbWarn(e) }
        clearReloads();               // 到位即清零本面板的重载预算（本分区只有本面板，清零不会让对侧无限刷）
        dropClaim();                  // ★ 到位即让位：让另一个 AI 面板去改当前会话键（两边各一次就都到位）
        last = Date.now();
        refreshDiag(null);
        return;
      }
      if (Date.now() - last < 1500) return;
      // ① 精确 id 点行（最稳）：引擎会话行带 data-row-key="session:<id>"，点到目标行就是应用自己的
      //   导航，不需要改存储、不需要重载。2026-12-02 起不再按标题认人。
      if (SESSION_ID) {
        const idRow = rowById(SESSION_ID);
        if (idRow) { doClick({ el: idRow, by: '会话 id' }); forceHide(); return; }
      }
      // ⓪ 直达通道（写**本面板自己分区**的 dsh.sessions.current + reload 一次）★2026-09-19 三次定稿·重新启用★
      //   早先删掉它，是因为"两个面板共用 persist:harness、键只有一个值"⇒ 互抢 + 8 秒级对刷
      //   （用户实感「每隔一会跳一下刷新、一打字就断」）。
      //   现在每个带 sessionId 的面板有**自己的分区**（webview 的 panelPartition(meta)）⇒
      //   本面板写的键只有本面板读得到 ⇒ 互抢在结构上不可能 ⇒ 这条通道重新成为**首选**钉法。
      //   探针实测（<盘根>:\DSH\工具\probe-seed\，全新分区）：写目标 id + reload ⇒ 1.4 秒落在目标会话。
      //   预算：最多 RELOAD_MAX 次、两次之间隔 reloadGap()（sessionStorage 计数，跨 reload 存活，
      //   而且只在**本分区本面板**里，不会再被对侧清零）。用完就退回 ① 点侧栏会话行，不会无休止重载。
      //   ⚠ 判"到没到位"仍然只看本面板画面（titlePinned）—— 那是唯一可信的本面板状态；
      //     这里读键只用于判断"要不要写"，不用于判断"成没成"。
      // 2026-11-01 宿主反馈「每 3 秒自动刷新」⇒ 这里不再自动整页 reload：
      //   只给「未钉上」提示条，用户点它才刷新（手动 ⟳），避免面板自己不停重刷。
      const showPinNeedRefresh = () => {
        try {
          let tip = body.querySelector('.pin-need-refresh');
          if (!tip) {
            tip = document.createElement('div');
            tip.className = 'pin-need-refresh';
            tip.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:9999;max-width:420px;padding:10px 14px;' +
              'border:1px solid rgba(251,191,36,.65);background:rgba(32,24,8,.96);color:#fde68a;border-radius:var(--r-md, 10px);' +
              'font:13px/1.55 system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.45);cursor:pointer';
            tip.textContent = '⚠ 会话还没钉上（目标已写入，需刷新一次生效）· 点这里手动刷新';
            tip.title = '不会再自动刷新；点一下才刷新';
            tip.addEventListener('click', () => { try { location.reload(); } catch (e) { wbWarn(e) } });
            body.appendChild(tip);
          }
        } catch (e) { wbWarn(e) }
      };
      if (SESSION_ID) {
        const curSel = (() => { try { const s = readSel(); return (s && s.sessionId) ? String(s.sessionId) : ''; } catch (e) { return ''; } })();
        // 存储值不对 ⇒ 写目标 + 让宿主重载；存储值已对、但**选中行明确是别的会话**或画面明显是
        // 另一条会话（有标题、不是欢迎页），才允许兜底重载 —— 避免「键对、画面还没渲染」时反复刷新。
        const curRow = selectedRowId();
        const onOtherRow = !!curRow && curRow !== String(SESSION_ID);
        const drifted = curSel === String(SESSION_ID)
          && (onOtherRow || (tries >= 8 && !!titleOf() && !welcomeish()));
        if ((curSel !== String(SESSION_ID) || drifted) && readReloads() < RELOAD_MAX && (Date.now() - readReloadAt()) > reloadGap()) {
          bumpReloads();
          markReloadAt();
          if (writeSel(SESSION_ID)) {
            // 2026-11-12（P0：面板永远不切到 json 绑的会话）：侧栏在本面板是隐藏的（宽 0、无会话行），
            //   "按标题点行"这条路根本走不通；写对键后必须让**壳**帮本 webview 重载一次。
            //   这里只留信号，重载由宿主做（guest 里不再加第二处 location.reload，避免触发 check-injected 判据）。
            try { window.__pinNeedHostReloadAt = Date.now(); } catch (e) { wbWarn(e) }
            refreshDiag(null, true);   // 重载信号必须立刻可见（宿主下一轮读 __pinDiag 就要拿到）
            showPinNeedRefresh();
            return;
          }
        }
      }
      // 说明：走到这里只有一种情形 —— 标题还不像目标：可能应用还在加载（下一轮就好）、
      //   会话行还没渲染（下面会展开分组 / 临时显示侧栏）、或该会话 id 已失效（被归档/删除）。
      // ① 兜底：按标题在会话行里精确匹配（找不到时放宽再找一遍）
      let hit = findBest(false) || findBest(true);
      if (hit) { doClick(hit); forceHide(); return; }
      // 找不到会话行：逐个展开折叠的工作区分组（每轮展开一个，等 React 渲染下轮再找）
      const collapsed = collapsedGroups();
      if (collapsed.length) {
        expandedByUs.push(collapsed[0]);
        fire(collapsed[0]);
        refreshDiag(null);
        return;
      }
      // 分组都展开了仍找不到：侧栏被精简模式隐藏时虚拟列表可能整个不渲染 →
      // 临时让侧栏"有尺寸但不可见"，等渲染完再找（随后立刻恢复隐藏）。最多重试 6 轮。
      if (forceTimes < 6) {
        forceTimes++;
        forceShow();
        refreshDiag(null);
        setTimeout(() => {
          const h2 = findBest();
          if (h2) doClick(h2);
          forceHide();
        }, 900);
        return;
      }
      refreshDiag(null);
    };
    setTimeout(clickItem, 1000);
    // 切场景后先用 1.5s 快节奏重试 20 次（尽快到位），之后 4s 常驻守着
    const fastTimer = setInterval(() => {
      if (window.__kunActive === false) return;
      clickItem();
      if (++tries >= 20) clearInterval(fastTimer);
    }, 1500);
    setInterval(() => { if (window.__kunActive === false) return; clickItem(); }, 4000);
    // 2026-11-20：原来的独立 4s refreshDiag 与上面的 clickItem（内部本来就会刷）重复，删掉；
    //   诊断刷新现在由 refreshDiag 自身按 2 秒节流。
    // 幂等标记 + 轻量 tick：宿主的常驻定时器只会调 __pinTick（点一次 + 刷一次诊断），
    // 不再每次重投整份脚本 —— 见脚本开头的守卫。webview 内部重载后 window 重置，这里会重新执行。
    window.__pinGen = GEN;
    window.__pinTick = () => {
      if (window.__kunActive === false) return;
      // 2026-12-01（会话带项目走 · 二次修）：钉住一次后 clickItem 整段让位 ⇒ __pinDiag 会定格在
      //   「钉住那一刻」，宿主读到的 stored 永远是旧会话（用户在左侧切了会话也看不出来，
      //   文件 / Git 面板自然不跟）。这里每拍只刷「当前会话」这三个字段，不扫 DOM（不跑
      //   findBest / listCands），6 秒一次的代价可忽略。
      try {
        if (window.__pinDiag) {
          const s = readSel();
          window.__pinDiag.stored = (s && s.sessionId) ? String(s.sessionId) : '';
          window.__pinDiag.free = !!pinDone;
          window.__pinDiag.title = titleOf();
        }
      } catch (e) { wbWarn(e) }
      if (pinDone) return;
      try { clickItem(); } catch (e) { wbWarn(e) }
    };

    // ---- 聊天滚动锚定：面板展开/收起（webview 视口变大变小）时稳住聊天内容 ----
    // 目的：展开瞬间不要"内容乱跳"。规则：原本贴底 → 展开后仍贴底；否则保持原阅读位置。
    (() => {
      if (window.__expandAnchor) return;
      window.__expandAnchor = true;
      const findScroller = () => {
        let n = document.querySelector('[data-chat-flow]') || document.querySelector('[data-phase]');
        while (n && n !== document.body) {
          try {
            const cs = getComputedStyle(n);
            if (n.scrollHeight - n.clientHeight > 40 && /(auto|scroll)/.test(cs.overflowY)) return n;
          } catch (e) { wbWarn(e) }
          n = n.parentElement;
        }
        return document.scrollingElement || document.documentElement;
      };
      window.addEventListener('resize', () => {
        const el = findScroller();
        if (!el) return;
        const wasBottom = (el.scrollHeight - el.scrollTop - el.clientHeight) < 48;
        const prevTop = el.scrollTop;
        requestAnimationFrame(() => {
          try {
            if (wasBottom) el.scrollTop = el.scrollHeight;   // 原来贴底 → 继续贴底
            else el.scrollTop = prevTop;                     // 否则维持原来的阅读位置
          } catch (e) { wbWarn(e) }
        });
      }, { passive: true });
    })();
  })();`;
  const HARNESS_FIX_JS = harnessFixJs(HARNESS_WIDE_PIN_JS, NATIVE_SIDE, HARNESS_PIN_JS);

  const LIGHT_STATUS_JS = `(() => {
    const c = window.__kunFixFrame;
    return JSON.stringify({
      found: !!(c && c.isConnected && String(c.style.gridTemplateColumns || '').indexOf('minmax(') >= 0),
      grid: c ? c.style.gridTemplateColumns : '',
      wide: window.__wideTxt || '',
      hasChatFlow: (function () { try { return document.querySelectorAll('[data-chat-flow]').length; } catch (e) { return -1; } })(),
      // 右栏状态（文件预览抽屉）：none / collapsed / open / fullscreen —— 见 HARNESS_RIGHTBAR_CSS
      rightbar: (function () {
        try {
          const col = document.querySelector('[data-rightbar-col]');
          if (!col || !col.parentElement) return 'none';
          if (col.parentElement.hasAttribute('data-rightbar-fullscreen')) return 'fullscreen';
          return col.parentElement.hasAttribute('data-rightbar-collapsed') ? 'collapsed' : 'open';
        } catch (e) { return 'err'; }
      })(),
      title: document.title,
      url: location.href
    });
  })()`;
  // 2026-12-01：**会话带项目走**（只对写了 `sessionProjectFollow` 的面板开，目前只有 code-dev 的 cd-ai）。
  //   来源：引擎左侧列表点了哪条会话，本分区 `dsh.sessions.current` 就会写新的会话 id；
  //   壳拿这个 id 去 scene:sessions 里查它的 cwd —— 会话的 cwd 就是项目目录。
  //   同步三件事：① 写场景 json 的 pinTarget / repo（`scene:switch-project`，不动 sessionId）；
  //              ② 文件面板原地跳到项目根（`__kunFiles`）；③ Git 面板原地换仓库（`__kunGit`）。
  //   ⛔ 不重建场景 / 不重挂 AI 面板 —— 那会把聊天滚动和输入框一起清掉。
  //   2026-12-01 二次修（用户实测「切了项目会话，文件 / Git 面板全不动」）：
  //     ① 原来只在加载后**前 10 秒**的 injectFix 里读一次（hostTimer 10 秒就被 clear）⇒ 之后整个机制停摆。
  //        现在独立 2 秒轮询（followTimer），与 injectFix 解耦；
  //     ② 原来读 __pinDiag.stored，而钉住成功后 clickItem 立即让位、refreshDiag 不再刷新 ⇒ 读到的是旧会话。
  //        现在直接读本分区 localStorage 的当前会话（引擎写的就是它，最权威），__pinDiag 只用来判「钉会话放手没」。
  const FOLLOW = (meta && meta.sessionProjectFollow) || null;
  let lastFollowSid = '';
  let followBusy = false;
  const followWarned = {};      // 同一个没接入的目录只提示一次，别每切一条会话就弹
  const followTries = {};       // 会话索引还没落盘时（刚建的会话）给几拍机会，别一次就放弃
  const followSeatPin = {};     // sid → 最近一次登记「工位会话」用的 pin（项目正名优先，目录名兜底）
  let followPending = null;     // { sid, row, at }：钉会话还没放手时先记住解析结果，别每拍重读索引
  const normPath = (p) => String(p || '').replace(/[\\/]+/g, '\\').replace(/\\+$/, '').toLowerCase();
  // 只读「本分区当前会话」（约 100 字节），比读 __pinDiag 可靠：那份快照在钉住后会停更。
  const FOLLOW_PROBE_JS = `(() => {
    try {
      const s = JSON.parse(localStorage.getItem('dsh.sessions.current') || 'null');
      return JSON.stringify({
        stored: (s && s.sessionId) ? String(s.sessionId) : '',
        free: !!(window.__pinDiag && window.__pinDiag.free)
      });
    } catch (e) { return ''; }
  })()`;
  // 登记成「这个工位的会话」（2026-12-01）：不登记的话，这条会话在记忆回响那边查不到归属，
  // 会被当成「不属于任何场景」，只有一段最小身份 —— 而用户明明就是在程序开发里切过去的。
  // pin 用「项目正名」而不是目录名：记忆回响按 项目.json 的 name / aliases 认项目，目录名不一定对得上。
  const seatSession = async (sid, pin) => {
    const p = String(pin || '');
    if (followSeatPin[sid] === p) return;
    followSeatPin[sid] = p;
    try {
      const app = window.app || {};
      if (typeof app.sceneSeatSession === 'function') {
        await app.sceneSeatSession(meta.scenario, meta.id, sid, { pin: p });
      }
    } catch (e) { wbWarn(e) }
  };
  const followProjectOfSession = async (d) => {
    if (!FOLLOW || !d || followBusy) return;
    const sid = String(d.stored || '');
    if (!sid || sid === lastFollowSid) return;
    const app = window.app || {};
    if (typeof app.sceneSessions !== 'function' || typeof app.sceneSwitchProject !== 'function') return;
    followBusy = true;
    try {
      // 1. 这条会话在哪个目录（同一个 sid 的解析结果先记住：钉会话还没放手时会连判几拍）
      let row = (followPending && followPending.sid === sid) ? followPending.row : null;
      if (!row) {
        const r = await app.sceneSessions(meta.scenario, meta.id);
        row = ((r && r.ok && r.sessions) || []).filter((x) => String(x.id) === sid)[0];
        if (!row || !row.cwd) {
          // 刚建的会话，会话索引可能还没落盘：给 5 拍（约 10 秒）机会；还查不到就认怂，等下一次切换。
          // ⛔ 别在这里就把 lastFollowSid 记死 —— 那样一次查不到就永远不再跟这条了。
          followTries[sid] = (followTries[sid] || 0) + 1;
          if (followTries[sid] >= 5) lastFollowSid = sid;
          return;
        }
        delete followTries[sid];
        followPending = { sid: sid, row: row, at: Date.now() };
      }
      // 1b. 先按目录名登记一次（查不到项目正名时也能有个归属）；已经登记过正名的别再降级写一遍
      if (!followSeatPin[sid]) await seatSession(sid, row.dir);
      // 面板刚加载时拿到的第一条：钉会话脚本还没放手（free=false）就先别动项目 —— 它正在把面板
      // 收敛回 json 绑的那条，这会儿跟着走会把项目切来切去。等它钉住（free）再按「实际停在哪条」判一次；
      // 实在等不到（绑的会话没了 / 补丁没生效）就 8 秒后按现状判，别让文件 / Git 一直停在旧项目。
      // ⛔ 这里 return 时**不提交** lastFollowSid：下一拍还要用同一条会话接着判。
      const settled = !!d.free || !!(followPending && (Date.now() - followPending.at) > 8000);
      if (!lastFollowSid && !settled) return;
      lastFollowSid = sid;
      followPending = null;
      if (disposed) return;   // 期间用户切走了场景：别再往这个工位回写（面板已被回收）
      // 2. 已经是当前项目就不动
      const cur = await app.sceneProjects(meta.scenario, meta.id);
      const curRoot = cur && cur.ok && cur.current && cur.current.root;
      if (curRoot && normPath(curRoot) === normPath(row.cwd)) {
        // 同一个项目：把 seat 的 pin 修正成项目正名（目录名不一定等于项目名，别名也可能不同）
        await seatSession(sid, (cur.current && cur.current.name) || row.dir);
        return;
      }
      // 3. 写 pinTarget（只动定位，不动会话）
      const sw = await app.sceneSwitchProject(meta.scenario, meta.id, row.cwd);
      if (!sw || !sw.ok) {
        // 以前只在 needOnboard 时提示，其它失败（尤其 notListed）一声不响 ⇒ 用户只看到面板不动。
        if (!followWarned[row.cwd]) {
          followWarned[row.cwd] = true;
          const nm = row.dir || row.cwd;
          if (sw && sw.needOnboard) {
            window.__tbsToast('「' + nm + '」还没接入项目：文件 / Git 面板不跟。接入入口在 工作台控制台 → 功能台 → 项目', false, 9000);
          } else if (sw && sw.notListed) {
            window.__tbsToast('「' + nm + '」不在项目列表里：先在 工作台控制台 → 功能台 → 项目 接入，文件 / Git 面板才会跟着切', false, 9000);
          } else {
            window.__tbsToast('切项目失败，文件 / Git 面板没跟过去：' + ((sw && sw.err) || '原因未知'), true, 9000);
          }
        }
        return;
      }
      // 4. 两个面板原地跟过去（有就切，没有就算了，不阻塞）
      try {
        if (FOLLOW.files && window.__kunFiles && window.__kunFiles[FOLLOW.files]) window.__kunFiles[FOLLOW.files].open(row.cwd);
      } catch (e) { wbWarn(e) }
      // Git 只在后端真写了 repo 时才换（项目根不是 git 仓库 / 伞目录还没选子仓时后端按规矩不动）。
      // 没换也要让 Git 面板重读「当前项目」：它要在顶部显示「未选（grape 有 3 个仓）」并给出选择入口。
      const gitRoot = (sw.git && sw.git.changed) ? String(sw.git.root || '') : '';
      try {
        if (gitRoot && FOLLOW.git && window.__kunGit && window.__kunGit[FOLLOW.git]) {
          window.__kunGit[FOLLOW.git].setRepo(gitRoot);
        } else if (FOLLOW.git && window.__kunGit && window.__kunGit[FOLLOW.git]
          && typeof window.__kunGit[FOLLOW.git].refreshProject === 'function') {
          window.__kunGit[FOLLOW.git].refreshProject();
        }
      } catch (e) { wbWarn(e) }
      // 4b. 面板重建（⟳）是按 meta 重画的 ⇒ 内存里的 meta 一起跟上，否则用户点一次 ⟳
      //     Git 又回到旧仓库 / AI 面板又按旧 pinTarget 认项目（磁盘上的场景 json 已经是新的了）。
      try {
        if (Array.isArray(meta.pinTarget) && sw.project && sw.project.name) meta.pinTarget[0] = String(sw.project.name);
      } catch (e) { wbWarn(e) }
      try {
        const gid = String(FOLLOW.git || '').replace(/"/g, '\\"');
        const gm = gid ? document.querySelector('#grid .panel[data-panel-id="' + gid + '"]') : null;
        if (gitRoot && gm && gm.__meta && Object.prototype.hasOwnProperty.call(gm.__meta, 'repo')) gm.__meta.repo = gitRoot;
      } catch (e) { wbWarn(e) }
      // 4c. 项目已切过去 ⇒ seat 的 pin 换成项目正名（记忆回响据此挂项目薄卡 / 项目记忆）
      await seatSession(sid, (sw.project && sw.project.name) || row.dir);
      // 项目根不是 git 仓库 / 伞目录还没选子仓时后端不动 Git 面板（warnings 里记一条）—— 说清楚，别让人以为全跟了
      const noGit = (sw.warnings || []).some((w) => /不是 git 仓库|还没选用哪个/.test(String(w)));
      const gitRepos = (sw.git && Array.isArray(sw.git.repos)) ? sw.git.repos : [];
      const gitNote = !noGit ? '' : (gitRepos.length > 1
        ? '（Git 面板没跟：项目有 ' + gitRepos.length + ' 个仓，去 Git 面板顶部选一个）'
        : '（Git 面板没跟：不是 git 仓库）');
      window.__tbsToast('已跟着会话切到项目：' + ((sw.project && sw.project.name) || row.dir || row.cwd)
        + gitNote, false, noGit ? 8000 : 4000);
    } finally {
      followBusy = false;
    }
  };

  // 2 秒一拍：读「本分区当前会话」→ 变了就让项目 / 文件 / Git 跟过去。
  //   ⛔ 别塞回 injectFix：那条宿主定时器只在前 10 秒跑（之后被 clear），而用户切会话是随时的事。
  const followPoll = async () => {
    if (disposed || !FOLLOW || followBusy) return;
    if (!wv || typeof wv.executeJavaScript !== 'function') return;
    let d = null;
    try {
      const raw = await wv.executeJavaScript(FOLLOW_PROBE_JS);
      if (raw) d = JSON.parse(raw);
    } catch (e) { wbWarn(e); return; }   // webview 正在换页 / 还没加载好：下一拍再读，不算错
    if (!d || !d.stored) return;
    // 派发以「用户此刻在看的那条」为准：这条也跟着 2 秒轮询保鲜（injectFix 只在前 10 秒写它）
    try { (window.__panelSession || (window.__panelSession = {}))[meta.id] = String(d.stored); } catch (e) { wbWarn(e) }
    try { await followProjectOfSession(d); } catch (e) { wbWarn(e) }
  };

  const injectFix = async () => {
    // 2026-11-20：insertCSS 每次调用都会往页面里加一份同样规则（以前 30 秒内投 20 次 = 20 份），
    //   样式表越叠越多、选择器匹配越来越慢。现在每个页面只插一次；dom-ready（新页面）时复位。
    if (!cssDone) {
      try { await wv.insertCSS(HARNESS_CHAT_CSS); cssDone = true; } catch (e) { wbWarn(e) }
      if (WANT_BUBBLE) { try { await wv.insertCSS(HARNESS_BUBBLE_CSS); } catch (e) { wbWarn(e) } }
    }
    let simplify = '';
    let wideTxt = '';
    let rbTxt = '';
    try {
      let r;
      if (!fixDone) {
        // 拖文件进对话窗口（幂等脚本，装上监听后重复执行只返回）
        try { await wv.executeJavaScript(HARNESS_DROP_JS); } catch (e) { wbWarn(e) }
        r = await wv.executeJavaScript(HARNESS_FIX_JS);
        fixDone = true;
      } else {
        // 已装过：只取轻量状态（约 1KB），不再每 2.5 秒重投一份含 PIN 的完整脚本
        r = await wv.executeJavaScript(LIGHT_STATUS_JS);
      }
      let info = null;
      // r 可能是 undefined（guest 侧脚本返回空）：JSON.parse(undefined) 只会刷一条无意义的报错
      if (r) { try { info = JSON.parse(r); } catch (e) { wbWarn(e) } }
      injectFails = 0;   // 这一轮注入成功，连续失败计数清零（injectWarned 保留：真坏过只报一次）
      if (info && info.found) simplify = '精简 ✓';
      else if (info) simplify = '等界面…';
      // 铺满实测（例 `铺满 1列 1576/1592px`）：两者只差十几像素（我们留的那 16px）就是铺开了；
      // 还差几百像素说明页面里没有 [data-chat-flow]（引擎换版了）——见文件上方「会话列铺满」。
      if (info && info.wide) { simplify += (simplify ? ' · ' : '') + '铺满 ' + info.wide; wideTxt = info.wide; }
      // 右栏（文件预览抽屉）状态：none = 容器不在（引擎换版，选择器漂了）——以后「点文件没反应」先看这行
      if (info && info.rightbar) {
        rbTxt = ({ none: '没找到容器（引擎换版？选择器可能漂了）', collapsed: '收起（点会话里的文件名应自动展开）', open: '抽屉已展开', fullscreen: '全屏展开', err: '读取失败' })[info.rightbar] || info.rightbar;
      }
    } catch (e) {
      // 首轮/换页首轮：guest 还没就绪，下一轮会重试 ⇒ 记 debug 不报 warn；
      // 连续 3 次都失败才按真错误报一次（之后不再刷）。
      injectFails += 1;
      if (injectFails >= 3 && !injectWarned) { injectWarned = true; wbWarn(e); }
      else if (injectFails < 3) { try { console.debug('[wv:inject] 首轮注入未就绪，稍后重试：' + ((e && e.message) || e)); } catch (err) { /* 可静默：调试输出本身失败，无副作用 */ } }
    }
    // 钉会话诊断：HARNESS_PIN_JS 每次注入都会刷新 window.__pinDiag，这里读回来显示在面板标题行
    let pinTxt = '钉会话: 检测中…';
    try {
      const d = await wv.executeJavaScript('window.__pinDiag || null');
      if (d && d.targets) {
        // 1. 2026-11-12（P0：面板永远不切到 json 绑的会话）：guest 侧已把「该显示哪条会话」写进分区键，
        //    但它自己没有可靠的切法（侧栏在本面板被隐藏，宽 0、无会话行）⇒ 由宿主重载本 webview 一次。
        //    每个 needReloadAt 只重载一次（时间戳去重），不会变成循环刷新。
        if (d.needReloadAt && d.needReloadAt !== lastPinReloadAt) {
          lastPinReloadAt = d.needReloadAt;
          try { if (window.app && window.app.diagLog) window.app.diagLog('[pin] reload panel; expected=' + (d.sessionId || '') + ' stored=' + (d.stored || '')); } catch (e) { wbWarn(e) }
          // 2026-12-02：读走就把 guest 侧信号清掉，避免下一次注入又把同一个时间戳当新请求；
          //   去重变量在 panel 作用域（见上方 lastPinReloadAt 声明）。
          try { await wv.executeJavaScript('window.__pinNeedHostReloadAt=0; "ok"'); } catch (e) { wbWarn(e) }
          try { wv.reload(); } catch (e) { wbWarn(e) }
        }
        const want = [String(d.sessionTitle || '')].filter(Boolean).concat(d.targets || []).join(' / ');
        const nz = (s) => String(s == null ? '' : s).toLowerCase().replace(/\s+/g, ' ').trim();   // ⚠ 保留空格：别把 'DSH 改造' 和 'DSH改造' 混成一个（同名孪生会话）
        // 面板当前显示的会话名（取自侧栏高亮行标题，权威）作为最终判据
        const live = String(d.title || '');
        const liveN = nz(live);
        // 2026-12-02（修「重启后主会话换人」）：有 sessionId 时，标题命中不再单独算数 ——
        //   人格场景所有会话都叫「胡闹的大肥鱼 · …」，前缀一致会把私聊/群聊/旧对话误报成"已钉"。
        const idOk = !d.sessionId || String(d.stored || '') === String(d.sessionId);
        const okName = (!!d.sessionTitle && liveN === nz(d.sessionTitle)) ||
          (!d.sessionId && (d.targets || []).some(t => { const tn = nz(t); return tn && liveN.indexOf(tn) >= 0; }));
        const boundOk = !!(d.bound && d.bound.title && liveN === nz(d.bound.title)
          && (!d.sessionTitle || nz(d.bound.title) === nz(d.sessionTitle)));
        const ok = (boundOk || okName) && idOk;
        // 2026-11-12（P0 自检）：期望 sessionId 与面板实际用的（分区存储）不一致就明说，别静默显示别的会话
        if (!idOk && d.sessionId) {
          try { if (window.app && window.app.diagLog) window.app.diagLog('[pin] mismatch expected=' + d.sessionId + ' stored=' + (d.stored || '') + ' partition=' + (wv.getAttribute('partition') || '') + ' lsKeys=' + ((d.lsKeys || []).join(','))); } catch (e) { wbWarn(e) }
        }
        const unbound = !d.sessionId && !d.sessionTitle && !(d.targets || []).length && !(d.bound && d.bound.title);
        // 2026-11-17：0 轮空会话在引擎里就是 hero 页 —— 存储里指向的正是本面板的会话时，这是**正常态**，
        //   不能再显示「未切到」（用户会以为面板坏了）。真正没切到 = 存储不一致或指向的是别的会话行。
        const storedMatch = !!d.sessionId && String(d.stored || '') === String(d.sessionId);
        const emptyOk = !ok && !boundOk && idOk && storedMatch && !!d.blankPage && !d.lockedPicker;
        // 空会话页但输入框还被锁成「选择一个工作区开始」⇒ 引擎里的工作区兜底没生效（补丁丢了 / 没重启整壳）
        const lockedOk = !ok && !boundOk && idOk && storedMatch && !!d.lockedPicker;
        pinTxt = unbound ? '○ 未绑定 · 面板自由选会话'
          : (d.free ? '○ 已放手 · 会话跟左侧列表走'
            : (boundOk ? '✓ 已钉绑定' : (ok ? '✓ 已钉'
            : (emptyOk ? '✓ 已绑定 · 空会话（可直接开聊）'
              : (lockedOk ? '⚠ 已绑定 · 但引擎还要选工作区（补丁/重启未生效）'
                : ('未切到 · ' + (live || '读不到当前会话')))))));
        if (unbound) diag.title = '该面板未绑定任何会话（场景 json 里没写 sessionTitle / sessionId / pinTarget）\n' +
          '面板停在它当前显示的会话上，不会被自动切换，也不再去找侧栏。\n' +
          '要重新绑定：给该面板补 sessionTitle + sessionId，再切一次场景即可（改了就会立刻生效）。';
        else diag.title = '该面板应对应的会话：' + want +
          '\n指定会话 id：' + (d.sessionId || '（未指定 · 靠标题匹配）') +
          '\n应用存储里的当前会话：' + (d.stored || '（空）') + (String(d.stored) === String(d.sessionId) && d.sessionId ? ' ✓ 一致' : '') +
          (d.sessionId ? ('\n会话自检：' + (idOk ? '期望 id 与存储一致 ✓' : ('不一致 ✗（期望 ' + d.sessionId + ' / 实际 ' + (d.stored || '空') + '）'))) : '') +
          (d.reloads ? ('\n直达通道残留计数 ' + d.reloads + ' 次（该通道已停用）') : '') +
          '\n面板当前显示的会话：' + (live || '（读不到）') + (d.titleSrc ? ('（来源：' + d.titleSrc + '）') : '') +
          (d.bound && d.bound.title ? ('\n已记住的会话标题：' + d.bound.title) : '\n已记住的会话标题：（无 · 首次按名字找）') +
          '\n界面可识别会话行/选中行数：' + (d.rows == null ? '未知' : d.rows) +
          (d.matched ? ('\n已定位到会话行：' + d.matched + '（' + d.by + '）') : '\n未定位到目标会话行（分组折叠或列表未渲染）') +
          (d.cands && d.cands.length ? ('\n界面里能看到的会话/行：' + d.cands.join(' ｜ ')) : '\n界面里能看到的会话/行：（读不到）') +
          (wideTxt ? ('\n会话列铺满：' + wideTxt + '（列宽 / 可用宽；只差十几像素＝已铺满，差几百＝没铺上，多半引擎换版了）') : '') +
          '\n\n点击此处 = 忘掉记住的标题，重新按会话名匹配';
      }
      // 2026-12-01：用户可能在左侧列表点了别的项目的会话 —— 让项目跟着会话走。
      //   ⛔ 这里不再调 followProjectOfSession：d 是 __pinDiag 快照（钉住后会停更，最多差 6 秒），
      //     拿它去切项目会把「刚切过去」又切回来。真源是 followPoll（2 秒一拍，直读本分区 localStorage）。
      //   把「本面板此刻的会话」记到全局，供派发弹窗取「派发方」。
      //   场景 json 里的 sessionId 是静态绑定值，用户切过会话后它就不代表现状了；
      //   派发若回退到静态值，回执会送到主会话而不是用户手上这条（见 ipc/dispatch.js 注释）。
      // d 可能是 null（guest 还没写出 __pinDiag）：这行在 if 块外，必须自带守卫，否则每轮刷 “reading 'stored'”
      try { (window.__panelSession || (window.__panelSession = {}))[meta.id] = String((d && d.stored) || ''); } catch (e) { wbWarn(e) }
    } catch (e) { wbWarn(e) }
    // 2026-12-01：标题行只留「真异常」；精简 / 铺满 / 已钉 / 气泡 全部进 ⋯ 菜单的诊断块。
    diagDetail = '状态：' + pinTxt + (diag.title ? '\n' + diag.title : '');
    if (simplify) diagDetail += '\n布局：' + simplify;
    if (wideTxt) diagDetail += '\n铺满：' + wideTxt;
    if (rbTxt) diagDetail += '\n右栏（文件预览抽屉）：' + rbTxt;
    const diagWarn = /^(⚠|未切到|○ 未绑定)/.test(pinTxt);
    diag.textContent = diagWarn ? pinTxt : '';
    diag.style.display = diagWarn ? '' : 'none';
    // 气泡样式命中自检：选择器漂了会静默失效 —— 只进诊断块，不再占标题行
    if (WANT_BUBBLE) {
      try {
        const bd = await wv.executeJavaScript(BUBBLE_DIAG_JS);
        if (bd) diagDetail += '\n气泡自检：' + bd;
      } catch (e) { wbWarn(e) }
    }
  };
  // 主进程那条通道：只用来截图 + 写日志，便于排查「注入成功但界面没变」。
  // ⚠ 2026-12-01 收敛：布局 CSS / 修复 JS 的唯一真源就是本文件这两份常量（按 nativeSidebar 分流），
  //   主进程那份副本已经删掉 —— 它以前按老规矩压单列、藏侧栏，把引擎左列盖回去（左侧列表「展开不了」）。
  //   ⛔ 别再往 main.js 塞第二份布局注入。
  const mainInject = () => {
    try {
      if (!wv || !wv.getWebContentsId) return;
      const id = wv.getWebContentsId();
      if (id === -1 || typeof window.app.injectHarnessPanel !== 'function') return;
      window.app.injectHarnessPanel(id, '面板 ' + meta.id + (NATIVE_SIDE ? '（原生侧栏）' : '') + ' 布局已注入');
    } catch (e) { wbWarn(e) }
  };

  // 2026-11-17（「启动后显示『引擎尚未就绪』，要点一次『重新加载』才正常」）：
  //   引擎冷启动实测 60–70s（pnpm 兜底入口），而 harness:ready 广播时 token 往往还没打印出来
  //   ⇒ 面板第一次渲染必然撞在「没就绪」上。从前这里写完一行提示就 return、什么都不再试，
  //   只能靠人点一次「重新加载」。现在两条自动通道都不依赖用户：
  //     ① harness:ready 广播一到立刻重来（不等轮询）；
  //     ② 自己短轮询兜底（间隔 1.5s，最长 3 分钟；超时才提示看 server.log 并留手动「重试」）。
  const WAIT_RETRY_MS = 1500;         // 未就绪时的自动重试间隔
  const WAIT_MAX_MS = 180000;         // 自动重试上限（冷启动 70s 量级留足余量）
  let waitTimer = null;
  let waitSince = 0;
  let waitText = '';
  let unhookReady = null;
  let loading = false;                // 串行化：自动重试 / 手动点「重试」不并发建两份 webview
  const clearWait = () => { if (waitTimer) { clearTimeout(waitTimer); waitTimer = null; } };
  const retryBtn = el('button', 'file-refresh', '🔄 重试');
  retryBtn.title = '立刻再问一次引擎是否就绪（一般不用点，界面会自己进来）';
  retryBtn.addEventListener('click', () => {
    if (loading) return;            // 正在问引擎（一次最多 10s），别并发再发一次
    clearWait();
    waitSince = 0;
    waitText = '';
    msg.textContent = '正在加载对话窗口…';
    load();
  });
  const paintWait = (text) => {
    if (text !== waitText) { msg.textContent = text; waitText = text; }
    if (retryBtn.parentNode !== msg) msg.appendChild(retryBtn);
  };
  // 就绪广播在 preload 里是持久监听（没有退订）⇒ 全局只挂一个，各面板把自己的「重来」登记/摘除。
  const readyHook = window.__harnessReadyHook || (window.__harnessReadyHook = { subs: {}, installed: false, seq: 0 });
  const hookReady = (fn) => {
    const key = String(meta.id || 'harness') + ':' + (readyHook.seq = (readyHook.seq || 0) + 1);
    readyHook.subs[key] = fn;
    if (!readyHook.installed) {
      readyHook.installed = true;
      try {
        if (window.app && typeof window.app.onHarnessReady === 'function') {
          window.app.onHarnessReady(() => {
            Object.keys(readyHook.subs).forEach((k) => {
              try { readyHook.subs[k](); } catch (e) { wbWarn(e) }
            });
          });
        }
      } catch (e) { wbWarn(e) }
    }
    return () => { try { delete readyHook.subs[key]; } catch (e) { wbWarn(e) } };
  };
  const scheduleRetry = (delay) => {
    if (disposed) return;
    clearWait();
    if (!waitSince) waitSince = Date.now();
    if (Date.now() - waitSince > WAIT_MAX_MS) {
      paintWait('引擎启动超时：已等 ' + Math.round((Date.now() - waitSince) / 1000) + ' 秒仍未就绪 · 可点「重试」，或看 外壳\\server.log');
      return;
    }
    waitTimer = setTimeout(() => { waitTimer = null; load(); }, delay);
  };

  const load = async () => {
    if (disposed || loading) return;
    loading = true;
    try {
      // 1. 等引擎（端口通 ≠ token 到手）：面板可能在引擎冷启动期间就被画出来
      const ready = await waitHarnessReady();
      if (disposed) return;
      if (!ready) {
        // 2a. 没就绪 ⇒ 登记「就绪广播一到就重来」+ 定时兜底，不再停成死页面等人点「重新加载」
        if (!unhookReady) unhookReady = hookReady(() => { scheduleRetry(0); });
        // 引擎当前阶段（init/check/spawn/wait/ready/error）由主进程给：区分「还在启动」和「就绪但 token 没到」
        let st = '';
        try { const v = await window.app.bootState(); st = (v && v.stage) || ''; } catch (e) { st = ''; }
        if (disposed) return;
        if (st === 'error') paintWait('引擎启动失败 · 可点「重试」重试启动，或看 外壳\\server.log');
        else if (st === 'ready') paintWait('引擎已就绪，正在等 token（到手后自动进入，不用点）…');
        else paintWait('引擎正在启动，界面就绪后自动进入…');
        scheduleRetry(WAIT_RETRY_MS * (st === 'error' ? 2 : 1));
        return;
      }
      // 2b. 就绪了 ⇒ 撤掉等待通道，避免后续广播再触发一次重复加载
      clearWait();
      waitSince = 0;
      waitText = '';
      if (unhookReady) { try { unhookReady(); } catch (e) { wbWarn(e) } unhookReady = null; }
      // 3. 拿到带 token 的地址后才挂 webview
      const url = await window.app.getHarnessUrl();
      body.innerHTML = '';
      wv = document.createElement('webview');
      wv.className = 'harness-wv';
      // ⚠ 分区策略（2026-09-19 三次定稿·探针实测）：**带 sessionId 的面板一板一分区**（panelPartition）。
      //   探针证据（<盘根>:\DSH\工具\probe-seed\，隐藏 Electron + 真引擎 + 全新分区）：
      //   写入 dsh.sessions.current = 目标 id 后 reload ⇒ 1.4 秒即落在目标会话（标题、正文全对）。
      //   旧注释"独立分区会卡在欢迎页"是误判（当时快照取太早）；但旧注释另一半是对的：
      //   共用分区时"写键 + reload"必然互抢 ⇒ 那才是 2026-09-19「每隔一会跳一下刷新」的真因。
      //   ⇒ 现在两者合起来用：分区私有 + 各自写自己的键，既确定又不互抢。
      //   没带 sessionId 的面板仍然退回 soloHarnessPartition()（主窗口 = persist:harness，与主标签同分区）。
      wv.setAttribute('partition', panelPartition(meta));
      wv.setAttribute('allowpopups', '');
      wv.addEventListener('dom-ready', () => {
        cssDone = false;
        fixDone = false;
        // guest 里 window 重置后默认是"运行中"：把宿主侧的暂停标记清掉，下一轮 park sync 会重新下发当前状态
        wv.__kunRunState = undefined;
        injectFix();
      });
      wv.addEventListener('did-finish-load', injectFix);
      // 主进程通道 + 宿主定时兜底：加载后前 10 秒每 2.5 秒重注入（dom-ready/did-finish-load 已各投一次）。
      //   主进程那条只跟 webContents 走一次（截图/建 CSS 已在主进程按时间限流，没必要每轮都问）。
      let mainInjectedId = -1;
      hostTimer = setInterval(() => {
        if (disposed) return;
        if (!wv || !wv.getWebContentsId) return;
        const idNow = wv.getWebContentsId();
        if (idNow === -1) return;
        if (idNow !== mainInjectedId) { mainInjectedId = idNow; mainInject(); }
        injectFix();
      }, 2500);
      setTimeout(() => { if (hostTimer) clearInterval(hostTimer); }, 10000);
      // 常驻钉住（2026-11-20）：不再每 5 秒重投整份 ~20KB 脚本，改成 6 秒调一次页面里已装的 __pinTick；
      //   整份重投降为 60 秒一次兜底（webview 内部真重载后 window 重置，需要它把脚本重新装回去）。
      pinTimer = setInterval(() => {
        if (disposed) return;
        try { if (wv && wv.executeJavaScript) wv.executeJavaScript('window.__pinTick && window.__pinTick(), 0').catch(function () { }); } catch (e) { wbWarn(e) }
      }, 6000);
      pinFullTimer = setInterval(() => {
        if (disposed) return;
        try { if (wv && wv.executeJavaScript) wv.executeJavaScript(HARNESS_PIN_JS + '\n' + HARNESS_DROP_JS).catch(function () { }); } catch (e) { wbWarn(e) }
      }, 60000);
      wv.setAttribute('src', url);
      body.appendChild(wv);
    } catch (e) {
      msg.textContent = '加载失败：' + (e && e.message || e);
    } finally {
      loading = false;
    }
  };
  load();
  // 2 秒一拍跟上「用户在引擎左侧切了会话」（只有写了 sessionProjectFollow 的面板才开，见上方 followPoll）
  if (FOLLOW) followTimer = setInterval(() => { followPoll(); }, 2000);
  // 场景切换清理：停止注入定时器（webview DOM 由 loadScenario 统一移除）
  return () => {
    disposed = true;
    clearWait();
    if (unhookReady) { try { unhookReady(); } catch (e) { wbWarn(e) } unhookReady = null; }
    if (hostTimer) clearInterval(hostTimer);
    if (followTimer) clearInterval(followTimer);
    if (pinTimer) clearInterval(pinTimer);
    if (pinFullTimer) clearInterval(pinFullTimer);
    if (switchCleanup) { try { switchCleanup(); } catch (e) { wbWarn(e) } }
    if (railCleanup) { try { railCleanup(); } catch (e) { wbWarn(e) } }
    // ⋯ 菜单：监听挂在 document、卡片挂在 body，面板销毁要一起摘，否则切场景越攒越多
    try { document.removeEventListener('pointerdown', onMoreDown, true); } catch (e) { wbWarn(e) }
    try { document.removeEventListener('keydown', onMoreKey, true); } catch (e) { wbWarn(e) }
    try { if (moreMenu.parentNode) moreMenu.parentNode.removeChild(moreMenu); } catch (e) { wbWarn(e) }
    try { if (window.__railRefresh) delete window.__railRefresh[String(meta.id)]; } catch (e) { wbWarn(e) }
  };
};
