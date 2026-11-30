// 渲染分区 · quote（从 renderers.js 拆出 · 2026-11-27 · M2）
//
// 本组面板：web · market · chart · board · usboard
// 为什么按领域一个文件：renderers.js 已 2.9 万行，改一个面板就是一整文件 diff；
//   同领域的面板一起改、一起 review、一起回滚，比一个类型一个碎文件好找。
//
// ⚠ 本文件**不声明** var renderers = {}（那是 renderers.js 的活），只往上面挂 type；
// ⚠ 顶层声明一律 function，不用 const/let —— ⟳ 会带时间戳重复加载本文件，重复声明会直接报错；
// ⚠ 加载顺序：renderers.js 在前（建对象 + 共享 helper），本文件在后（挂 type）。
//
/* global canvasFg, el, mktColor, oaEyeIcon, oaMaskIpHint, oaMasked, oaPoll, oaSyncScenario, oaToggleMask, panelHead, renderers, wbWarn */
renderers.web = (body, meta, head) => {
  oaSyncScenario(meta);
  const K = window.app && window.app.oa;
  body.classList.add('web-panel');

  // 探测按钮 + 周期小字：都放在标题行（小字紧跟标题，只显示秒数；按钮靠右）
  const refreshBtn = el('button', 'file-refresh', '🔄 探测');
  refreshBtn.title = '立即重新探测所有网址状态';
  // 在线数汇总：一眼看出有没有异常（红字提示）
  const summary = el('span', 'stat-refresh web-summary', '');
  // 演示脱敏：网址显示成遮罩版（⚠ 必须在 if (head) 块**外面**——card()/subLine() 在块外用它）
  const oaUrl = (u) => (oaMasked() ? oaMaskIpHint(String(u)) : String(u));
  if (head) {
    // 标题行专属类：CSS 靠它把这一行压成一行（见 styles.css 的 .kun-web-head）。
    // 不能靠 .web-panel 后代选择器——.web-panel 在 body 上，head 是 body 的兄弟节点。
    head.classList.add('kun-web-head');
    head.appendChild(el('span', 'stat-refresh', '30秒'));
    head.appendChild(summary);
    // 演示脱敏（2026-09-27 用户要求）：这一排末尾的空白处放一个眼睛，点一下遮住卡片网址的中间段。
    // 只遮「屏幕上显示的字」，点击打开 / 复制按钮拿到的仍是真网址。
    const webEye = el('button', 'stat-eye', '');
    webEye.type = 'button';
    webEye.innerHTML = oaEyeIcon(oaMasked());
    webEye.title = oaMasked() ? '显示完整网址（当前已遮住）' : '遮住网址中间（录屏用）';
    webEye.addEventListener('click', (ev) => {
      ev.stopPropagation();
      oaToggleMask(webEye, () => paint());   // paint 在本函数后面定义，点的时候早已就绪
    });
    head.appendChild(webEye);
    const acts = el('div', 'file-head-acts');
    // 「手机预览」：把线上站点开成 400×830 的手机窗口（配方同 界面预览\打开*.bat）。
    // 与卡片点击的区别：卡片走系统默认浏览器（普通标签页、不记登录）；
    // 这两个按钮用独立配置目录，登录状态记住，看界面不用反复登录。
    // 图标 + 文字拆成两个 span：面板窄时 CSS 只藏 .lb 保图标，
    // 不用 font-size:0 / ::first-letter 那套（emoji 不是"字母"，::first-letter 在 Chrome 里
    // 对 emoji 开头的文本不一定命中，会白折腾）。
    // ★ 2026-09-23 置顶按钮**不在面板上**了：挪进预览窗口内部（包装页右上角，挨着缩小/放大/关闭），面板保持干净。
    [['parent', '家长端'], ['teacher', '教师端'], ['jiaowu', '教务端']].forEach(([which, label]) => {
      const b = el('button', 'file-refresh web-preview-btn');
      b.type = 'button';
      const ico = el('span', 'ico', '📱');
      const lb = el('span', 'lb', label);
      b.appendChild(ico);
      b.appendChild(lb);
      b.title = '用手机尺寸独立窗口打开线上' + label + '（记住登录，不用反复登录）';
      b.addEventListener('click', () => {
        // 反馈只改文字部分，别把图标冲掉
        const old = lb.textContent;
        const back = (txt) => { lb.textContent = txt; setTimeout(() => { lb.textContent = old; }, 1600); };
        if (!(K && K.web && K.web.appWindow)) { back('不可用'); return; }
        Promise.resolve(K.web.appWindow(which)).then((r) => {
          if (r && r.ok) back('已打开');
          else back((r && r.err) || '打不开');
        }).catch(() => back('打不开'));
      });
      acts.appendChild(b);
    });
    acts.appendChild(refreshBtn);
    head.appendChild(acts);
  } else {
    body.appendChild(refreshBtn);
  }

  const grid = el('div', 'web-grid');
  body.appendChild(grid);

  // 常驻网址：即使主进程清单里没有，也自动补上（2026-09-11 官网下载中心 + 全部备用 + APK 下载）
  const ALWAYS_URLS = [
    {
      name: '<客户>官网', url: 'http://example.com:8084',
      links: [
        { label: '备用1', url: 'http://example.com:8081/site/' },
        { label: '备用2', url: 'http://example.com:8082/site/' },
        { label: '备用3', url: 'http://example.com:8083/site/' }
      ]
    },
    {
      name: 'APK 下载', url: 'http://example.com:8081/apk/teacher.apk',
      links: [
        { label: '教师端', url: 'http://example.com:8081/apk/teacher.apk' },
        { label: '家长端', url: 'http://example.com:8082/apk/parent.apk' },
        // ★ 2026-09-29 新增教务端 APK（`:8083/apk/admin.apk`，已上架并实测 HEAD 200 / 28,723,338 字节）
        { label: '教务端', url: 'http://example.com:8083/apk/admin.apk' }
      ]
    },
    // ★ 2026-09-29：教务端（手机版 H5）。主进程那份标题是「教务端·手机版」，用户要求去掉后缀 ⇒
    //   这里带 name，合并时就地改名（⟳ 即生效，不用等重启 GUI）；顺带保底：主进程清单丢了这项时自动补上。
    { name: '教务端', url: 'http://example.com:8083/m/' }
  ];
  const withAlways = (list) => {
    const out = (list || []).slice();
    // ★ 2026-09-29 修 bug：原来只给 u.url 去尾斜杠、x.url 没去 ⇒ **带尾斜杠的 URL 永远匹配不上**
    //   （官网/APK 没尾斜杠所以没暴露；教务端 `:8083/m/` 就中招：改不了名还多出一条重复卡）。两边一起归一化。
    const norm = (s) => String(s == null ? '' : s).replace(/\/+$/, '');
    ALWAYS_URLS.forEach(x => {
      const hit = out.find(u => norm(u.url) === norm(x.url));
      if (hit) {
        // 主进程清单已有该项 → 补上缺失的备用地址 / 附加链接
        // ★ 2026-09-29：名称以渲染层为准（用于「教务端·手机版」→「教务端」这类改名，⟳ 即生效）
        if (x.name) hit.name = x.name;
        if (!hit.backup && x.backup) hit.backup = x.backup;
        // ★ 2026-09-29：links 改成**取并集**（原来只在"主进程没有 links"时才补 ⇒
        //   主进程那份少了教务端时，渲染层加了也白加，非得重启 GUI 才看得到）。
        //   现在渲染层有、主进程没有的链接会按 URL 去重后追加；主进程那份（重启后生效）仍是权威来源。
        if (x.links && x.links.length) {
          hit.links = (hit.links || []).slice();
          x.links.forEach(l => {
            if (!hit.links.some(e => String(e.url) === String(l.url))) hit.links.push(l);
          });
        }
      } else {
        out.push(Object.assign({}, x));
      }
    });
    return out;
  };

  let urls = [], disposed = false, lastOk = false;

  // 复制地址：优先 Clipboard API，失败回退 execCommand（Electron file:// 环境双保险）
  const fallbackCopy = (txt) => {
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
      return ok;
    } catch (e) { return false; }
  };
  const copyText = (txt, btn) => {
    const feedback = (ok) => {
      btn.textContent = ok ? '✓' : '✕';
      if (ok) btn.classList.add('ok'); else btn.classList.remove('ok');
      btn.title = ok ? '已复制' : '复制失败（可手动选中复制）';
      setTimeout(() => { btn.textContent = '⧉'; btn.classList.remove('ok'); btn.title = '复制地址'; }, 1100);
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(() => feedback(true)).catch(() => feedback(fallbackCopy(txt)));
        return;
      }
    } catch (e) { wbWarn(e) }
    feedback(fallbackCopy(txt));
  };
  const copyBtn = (url) => {
    const b = el('button', 'web-copy', '⧉');
    b.type = 'button';
    b.title = '复制地址';
    b.addEventListener('click', (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
      copyText(url, b);
    });
    return b;
  };

  // 附加链接行（备用地址 / APK 等）：点这一行单独跳转，不触发卡片主跳转
  const subLine = (label, url, okState) => {
    const line = el('div', 'web-url-backup');
    line.title = '点击打开：' + oaUrl(url);
    line.appendChild(el('span', 'web-backup-tag', label));
    line.appendChild(el('span', 'web-backup-url', oaUrl(url)));
    line.appendChild(copyBtn(url));
    const ok = okState === true;
    const known = okState !== undefined && okState !== null;
    line.appendChild(el('span', 'web-dot ' + (ok ? 'ok' : 'down'), known ? (ok ? '● 在线' : '● 离线') : '● 待探测'));
    line.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (K && K.web && K.web.open) K.web.open(url);
    });
    return line;
  };

  const card = (u) => {
    const c = el('div', 'web-card ' + (u.ok ? 'up' : 'down'));
    const top = el('div', 'web-card-top');
    top.appendChild(el('span', 'web-name', u.name || u.url));
    const dot = el('span', 'web-dot ' + (u.ok ? 'ok' : 'down'), u.ok ? '● 在线' : '● 离线');
    top.appendChild(dot);
    c.appendChild(top);
    const hasLinks = Array.isArray(u.links) && u.links.length > 0;
    // 附加行里若有与主地址相同的项（如 APK 卡片的教师端）→ 不再重复显示主地址行
    const norm = (x) => String(x || '').replace(/\/+$/, '');
    const dupMain = hasLinks && u.links.some(lk => norm(lk.url) === norm(u.url));
    if (!dupMain) {
      const row = el('div', 'web-url-row');
      row.appendChild(el('span', 'web-url', oaUrl(u.url)));
      row.appendChild(copyBtn(u.url));
      c.appendChild(row);
    }
    // 备用地址（点这一行走备用，点卡片其余区域走主地址）
    if (u.backup) c.appendChild(subLine('备用', u.backup, u.backupOk));
    // 附加链接（官网全部备用入口 / APK 下载等，共用一个卡片）
    if (hasLinks) u.links.forEach(lk => c.appendChild(subLine(lk.label || '链接', lk.url, lk.ok)));
    const metaLine = el('div', 'web-meta',
      u.ok ? ('HTTP ' + (u.code != null ? u.code : '--') + ' · ' + (u.ms != null ? u.ms + 'ms' : '')) : ((u.err || '无法连接') + (u.ms != null ? ' · ' + u.ms + 'ms' : '')));
    c.appendChild(metaLine);
    c.appendChild(el('div', 'web-open', '点击在浏览器中打开 ↗'));
    // 点击 → 系统默认浏览器打开
    c.addEventListener('click', () => {
      if (K && K.web && K.web.open) K.web.open(u.url);
    });
    return c;
  };

  const paint = () => {
    grid.innerHTML = '';
    if (!urls.length) {
      grid.appendChild(el('div', 'web-empty', '未获取到网址（需接入 OA 场景）。'));
      return;
    }
    urls.forEach(u => grid.appendChild(card(u)));
    // 汇总在线情况（有异常时红字，方便一眼发现；未探测完不误报）
    const total = urls.length;
    const up = urls.filter(u => u.ok === true).length;
    const down = urls.filter(u => u.ok === false).length;
    const pending = total - up - down;
    if (summary) {
      if (down > 0) {
        summary.textContent = up + '/' + total + ' · ' + down + '异常';
        summary.style.color = 'var(--err)';
        summary.title = '异常：' + urls.filter(u => u.ok === false).map(u => u.name || u.url).join('、');
      } else if (pending === total) {
        summary.textContent = '探测中…';
        summary.style.color = '';
        summary.title = '';
      } else {
        summary.textContent = up + '/' + total;   // 2026-09-27 用户要求：去掉「· N待探」
        summary.style.color = '';
        summary.title = '全部网址状态正常';
      }
    }
  };

  let probeTick = 0;
  const probe = (all) => {
    if (!K || !K.web || !K.web.check) return;
    refreshBtn.disabled = true;
    refreshBtn.textContent = '探测中…';
    const payload = probePayload(all);
    probeTick++;
    if (!payload.length) { refreshBtn.disabled = false; refreshBtn.textContent = '🔄 探测'; return; }
    K.web.check(payload, !!all).then(res => {
      refreshBtn.disabled = false;
      refreshBtn.textContent = '🔄 探测';
      if (res && Array.isArray(res)) {
        // 新版主进程会回传 backupOk/links 状态 → 说明它只取响应头、不会下载整包
        if (res.some(r => r.backupOk !== undefined)) linksSupported = true;
        const byUrl = {};
        res.forEach(r => { byUrl[String(r.url)] = r; });
        // 合并状态（保留本轮未探测的卡片，如尚未支持探测的 APK）
        urls = urls.map(u => (byUrl[String(u.url)] ? Object.assign({}, u, byUrl[String(u.url)]) : u));
        paint();
      }
    }).catch(() => {
      refreshBtn.disabled = false;
      refreshBtn.textContent = '🔄 探测';
    });
  };

  // 探测负载：主进程未确认"只取响应头"前，不把 .apk 等大文件交给它
  // （旧版主进程 httpProbe 会 drain 正文 → 探测 31MB 的 APK 会真的下载整包）
  // 现主进程用 HEAD（服务器发送 0 字节）+ keep-alive，故每轮都探全部地址（含备用/APK），保证及时发现故障
  let linksSupported = false;
  const HEAVY_URL = /\.apk(\?|$)/i;
  const probePayload = () => urls
    .filter(u => linksSupported || !HEAVY_URL.test(u.url))
    .map(u => Object.assign({}, u, { links: linksSupported ? u.links : [] }));

  if (!K || !K.urls) {
    urls = [
      { name: '管理后台', url: 'http://example.com:8083' },
      { name: '教师端', url: 'http://example.com:8081' },
      { name: '家长端', url: 'http://example.com:8082' }
    ];
    urls = withAlways(urls).map(u => Object.assign(u, {
      ok: true, code: 200, ms: 0,
      backupOk: u.backup ? true : undefined,
      links: u.links ? u.links.map(lk => Object.assign({}, lk, { ok: true, code: 200, ms: 0 })) : undefined
    }));
    paint();
    return;
  }

  K.urls().then(us => {
    urls = withAlways(us);
    // 先用上次回写的状态填充（oa.db web_sites），随后立即探测刷新
    // ⚠ 2026-09-27：paint() 必须单独 try —— 渲染出错若冒泡到下面的数据 catch，
    //   那个 catch 会把 urls 清空 ⇒ 面板显示"未获取到网址"，真实原因被彻底藏起来。
    try {
      paint();
    } catch (e) {
      grid.appendChild(el('div', 'web-empty', '卡片渲染出错：' + ((e && e.message) || e)));
    }
    probe(true);   // 首次全量探测（含备用/APK）
  }).catch(() => {
    // 数据真取不到时，至少把常驻网址（官网/APK）画出来，不再给一个空面板
    urls = withAlways([]);
    paint();
  });
  refreshBtn.addEventListener('click', () => probe(true));   // 手动探测 = 全量
  const stopPoll = oaPoll(30000, () => { if (!disposed) probe(false); });
  return () => { disposed = true; stopPoll(); };
};

// ============ market：自选列表 + A股大盘（持久化本机数据库） ============
renderers.market = (body, meta, head) => {
  const K = window.app.stock;
  let list = [];            // 自选 watchlist
  let disposed = false;     // 场景隔离：切走场景后不再刷新/写库
  const table = el('div', 'mkt-table');

  // 模拟行情源（接 akshare 后替换为真实数据）
  const QUOTES = {
    '600519.SH': ['贵州茅台', '1426.00', '+0.82%', '+11.60'],
    '300750.SZ': ['宁德时代', '186.42', '-1.35%', '-2.55'],
    '002594.SZ': ['比亚迪', '241.88', '+2.10%', '+4.97'],
    '688981.SH': ['中芯国际', '88.55', '-0.44%', '-0.39'],
    '600036.SH': ['招商银行', '34.12', '+0.29%', '+0.10'],
    '601318.SH': ['中国平安', '52.60', '+0.77%', '+0.40'],
    '000858.SZ': ['五粮液', '128.90', '-0.62%', '-0.80'],
    'AAPL': ['Apple', '228.03', '+0.42%', '+0.95'],
    'NVDA': ['NVIDIA', '118.66', '+2.31%', '+2.68'],
    'MSFT': ['Microsoft', '417.11', '-0.18%', '-0.75'],
    'TSLA': ['Tesla', '231.28', '+1.10%', '+2.52'],
    'META': ['Meta', '502.10', '+0.85%', '+4.22']
  };

  // A股大盘（三大指数，紧跟标题显示，红绿涨跌）
  const INDEXES = [
    ['上证', '000001.SH', '3254.31', '+0.52%'],
    ['深证', '399001.SZ', '10417.42', '+0.87%'],
    ['创业板', '399006.SZ', '2152.66', '+1.23%']
  ];

  // 真实行情缓存：code -> { name, price, chg, pct }（腾讯接口）；接口失败时回退到 QUOTES 模拟
  let quotes = {};
  const idxEls = [];   // 每个指数的 [priceEl, pctEl] 引用，供刷新

  // ---- 标题栏（内容区只留数据，工具全部收进标题栏）：三大指数条 + 添加自选表单 ----
  const idxStrip = el('div', 'head-idx');
  const renderIndexes = () => {
    idxStrip.innerHTML = '';
    idxEls.length = 0;
    INDEXES.forEach(item => {
      const [name, code, price, pct] = item;
      const q = quotes[code] || { price, pct };   // 按原始代码（如 000001.SH）存取
      const s = el('span', 'idx-item');
      s.appendChild(el('span', 'idx-name', name));
      const priceEl = el('span', 'idx-price', String(q.price != null ? q.price : price));
      const pctEl = el('span', 'idx-pct', (q.pct != null ? (Number(q.pct) > 0 ? '+' : '') + q.pct + '%' : pct));
      pctEl.style.color = mktColor(pctEl.textContent);
      s.appendChild(priceEl);
      s.appendChild(pctEl);
      idxEls.push([priceEl, pctEl]);
      idxStrip.appendChild(s);
    });
  };

  const headExtra = el('div', 'head-extra');
  // 三大指数紧跟标题（第一行 title 之后），添加自选表单在第二行（见下方 addBox）
  head.appendChild(headExtra);
  head.insertBefore(idxStrip, headExtra);   // headExtra 已在 head 中，idxStrip 插到它前面

  // 代码 -> 腾讯接口格式：600519.SH -> sh600519；600519 -> sh600519；纯字母(含 SHOP/USB) -> us前缀
  const convCode = (code) => {
    const c = String(code || '').trim().toUpperCase();
    if (!c) return '';
    if (c.endsWith('.SH')) return 'sh' + c.slice(0, -3);
    if (c.endsWith('.SZ')) return 'sz' + c.slice(0, -3);
    if (/^\d+$/.test(c)) return (c[0] === '6' || c[0] === '9' ? 'sh' : 'sz') + c;
    if (/^(SH|SZ|HK)\d+/.test(c)) return c.toLowerCase();
    return 'us' + c;   // 纯字母美股 ticker → us 前缀
  };

  // 自选行情落库（quote_cache）：AI 上下文按「股票代码」读取现价。
  // 之前只在添加自选时写了 { name, time }（无价格），导致 AI 分析时现价为空。
  const fetchAndCacheListQuotes = async () => {
    if (disposed) return;
    try {
      const watch = await K.watch.list();
      const codes = [];
      (watch || []).forEach(w => { if (w.code && codes.indexOf(w.code) < 0) codes.push(w.code); });
      if (!codes.length) return;
      const res = await K.quote.realtime(codes);
      if (!(res && res.ok && res.quotes)) return;
      for (let i = 0; i < codes.length; i++) {
        const code = codes[i];
        const q = res.quotes[convCode(code)];
        if (q && q.price) {
          quotes[code] = q;                                  // 供面板显示
          try { await K.quote.cache(code, q); } catch (e) { wbWarn(e) }
        }
      }
    } catch (e) { wbWarn(e) }
  };

  // 拉取真实行情并刷新：指数 + 当前列表代码一起查
  let fetching = false;
  const fetchQuotes = async () => {
    if (fetching || disposed) return;
    fetching = true;
    const codes = [];
    INDEXES.forEach(([, code]) => codes.push(code));
    (list || []).forEach(item => codes.push(item.code));
    try {
      const res = await K.quote.realtime(codes);
      if (res && res.ok && res.quotes) {
        // 腾讯返回 key 是 sh600519 这种，转回原代码格式存储：直接按 conv 后的 key 存
        const byConv = {};
        Object.keys(res.quotes).forEach(k => { byConv[k] = res.quotes[k]; });
        // 保留并合并（避免覆盖用户手动名）
        list.forEach(item => {
          const q = byConv[convCode(item.code)];
          if (q) {
            quotes[item.code] = q;
          }
        });
        INDEXES.forEach(([, code]) => {
          const q = byConv[convCode(code)];
          if (q) quotes[code] = q;
        });
        renderIndexes();
        refresh();
      }
    } catch (ex) {
      // 接口失败：保持模拟/上一次数据
    }
    fetching = false;
    // 自选现价落库（供 AI 上下文与重启后读取）
    fetchAndCacheListQuotes();
  };
  renderIndexes();   // 首次渲染标题指数（convCode 已定义）

  // ---- 主体：添加自选表单（在标题栏，见 headExtra）+ 自选列表 ----
  const addBox = el('div', 'mkt-add');
  const watchInput = el('input', 'chat-field');
  watchInput.placeholder = '添加代码，如 600519 / AAPL';
  const btn = el('button', 'chat-send', '加入自选');
  btn.title = '添加股票到自选';
  addBox.appendChild(watchInput);
  addBox.appendChild(btn);

  const refresh = () => {
    table.innerHTML = '';
    {   // 自选列表（2026-09-16 起仅自选，持仓功能已整体移除）
      const headRow = el('div', 'mkt-row mkt-head');
      ['名称', '代码', '现价', '涨跌幅', '涨跌额', ''].forEach(h => headRow.appendChild(el('span', 'mkt-cell', h)));
      table.appendChild(headRow);
      if (!list.length) {
        table.appendChild(el('div', 'stat-sub', '还没有自选股。输入股票代码（如 600519 或 AAPL）添加。'));
      }
      list.forEach(w => {
        const q = quotes[w.code] || { name: (QUOTES[w.code] || [w.name])[0], price: (QUOTES[w.code] || ['', '--', '--', '--'])[1], pct: (QUOTES[w.code] || ['', '--', '--', '--'])[2], chg: (QUOTES[w.code] || ['', '--', '--', '--'])[3] };
        const row = el('div', 'mkt-row');
        row.appendChild(el('span', 'mkt-cell', q.name || w.name));
        row.appendChild(el('span', 'mkt-cell dim', w.code));
        row.appendChild(el('span', 'mkt-cell', q.price != null ? q.price : '--'));
        const pct = el('span', 'mkt-cell', q.pct != null ? (Number(q.pct) > 0 ? '+' : '') + q.pct + '%' : '--');
        pct.style.color = mktColor(pct.textContent);
        row.appendChild(pct);
        const amt = el('span', 'mkt-cell', q.chg != null ? (Number(q.chg) > 0 ? '+' : '') + q.chg : '--');
        amt.style.color = mktColor(amt.textContent);
        row.appendChild(amt);
        const del = el('button', 'mkt-del', '✕');
        del.title = '移出自选';
        del.addEventListener('click', async (e) => {
          e.stopPropagation();
          await K.watch.remove(w.code);
          await load();
        });
        row.appendChild(del);
        // 点击整行 → 联动 K线图表面板显示该股
        row.classList.add('mkt-sel');
        row.title = '点击查看 K线/分时分析';
        row.addEventListener('click', () => {
          window.dispatchEvent(new CustomEvent('stockSelect', {
            detail: { code: w.code, name: q.name || w.name }
          }));
        });
        table.appendChild(row);
      });
    }
  };

  const load = async () => {
    list = await K.watch.list();
    refresh();
    fetchQuotes();   // 加载列表后拉真实行情
  };

  // 添加自选：写 watchlist + quote_cache（AI 上下文按代码读现价）
  const doAdd = async () => {
    const code = watchInput.value.trim().toUpperCase();
    if (!code) return;
    const known = QUOTES[code];
    const name = known ? known[0] : (quotes[code] ? quotes[code].name : code);
    await K.watch.set(code, name);
    await K.quote.cache(code, { name, time: new Date().toISOString() });
    watchInput.value = '';
    await load();
  };
  btn.addEventListener('click', doAdd);
  watchInput.addEventListener('keydown', e => { if (e.key === 'Enter') doAdd(); });

  body.classList.add('mkt-body');
  // 添加自选表单也收进标题栏（见头部 headExtra），内容区只留数据
  headExtra.appendChild(addBox);
  const tableWrap = el('div', 'mkt-table-wrap');
  tableWrap.appendChild(table);
  body.appendChild(tableWrap);
  // 初始化：加载自选列表
  (async () => { await load(); })();
  // 每 60s 自动刷新一次真实行情；
  // 场景切换（loadScenario）时销毁定时器与后台刷新，避免跨场景泄漏与接口限流
  const refreshTimer = setInterval(() => { if (!fetching) fetchQuotes(); }, 60000);
  return () => {
    disposed = true;
    clearInterval(refreshTimer);
  };
};

// ============ chart：趋势看板（同花顺式专业 K线图 + 票号直达 + 板块趋势联动） ============
// 输入框+加号：输入票号直接查看（自动补全市场前缀）；默认显示上一次看的票（localStorage 持久化）；
// 板块雷达单击板块 → 本面板切换「板块趋势」视图（板块简介 + 近 N 日涨跌柱状图 + 成分股行情）
renderers.chart = (body, meta, panelHead) => {
  let chartStopped = false;   // ★2026-10-16：切走场景时停掉盘中 30 秒刷新
  const K = window.app.stock;
  const UP = '#e5484d', DOWN = '#2ebd85';
  const LAST_KEY = 'trend_last_v1';
  let state = {
    code: '600519.SH', name: '贵州茅台',
    period: 'day',           // 'min' | 'day' | 'week' | 'month'
    kline: [],               // K线数组 [date, open, close, high, low, volume]
    minute: [],              // 分时数组 ['0930 price vol amount']
    loading: false,
    nShow: 70,               // K线显示根数（时间轴缩放，30~250）
    viewEnd: 0,              // 可视窗口最后一根 K线下标（平移用），0=最新
    realtime: null           // 最近一次实时行情（含 preclose：分时"昨收"基准线要用它，不能用 K线收盘价兜）
  };
  let sectorTrend = null;    // 板块趋势模式：null=个股K线；{sector, market, quotes}

  // ---- 工具条：票号输入框+加号 + 股票名/现价 + 周期切换 → 全部并入「面板标题栏」同一排 ----
  // ★ 2026-09-20：行情串拆成 4 段（代码/名称/现价/涨跌）。名称可省略号收缩、代码与价格不收缩，
  //   于是 1 列宽面板（≈382px）里「标题 + 票号 + 行情 + 周期」也能压成单行，把标题栏高度让给 K 线图。
  const info = el('span', 'chart-stock');
  const infoCode = el('span', 'chart-stock-code', '600519.SH');
  const infoName = el('span', 'chart-stock-name', '贵州茅台');
  const infoPrice = el('span', 'chart-stock-price', '');
  const infoPct = el('span', 'chart-stock-pct', '');
  info.appendChild(infoCode); info.appendChild(infoName);
  info.appendChild(infoPrice); info.appendChild(infoPct);
  const codeInput = el('input', 'chart-input', '');
  codeInput.placeholder = '票号';
  codeInput.type = 'text';
  codeInput.title = '输入 A股代码或美股代码，回车/点＋立即查看；输入过程自动联想加载';
  const addBtn = el('button', 'chart-add', '＋');
  addBtn.title = '查看该票（回车等价）';
  const periods = [['分时', 'min'], ['日K', 'day'], ['周K', 'week'], ['月K', 'month']];
  const periodBar = el('div', 'chart-periods');
  const periodBtns = {};
  periods.forEach(([label, key]) => {
    const b = el('button', 'chart-period' + (key === 'day' ? ' on' : ''), label);
    b.addEventListener('click', () => { setPeriod(key); });
    periodBar.appendChild(b);
    periodBtns[key] = b;
  });
  // 侧栏开关（五档盘口 / 筹码分布）：与周期按钮同一排，外观沿用 .chart-period
  const sideSep = el('span', 'chart-side-sep', '');
  const btnBook = el('button', 'chart-period chart-side-t', '盘口');
  const btnChip = el('button', 'chart-period chart-side-t', '筹码');
  btnBook.addEventListener('click', () => { sideCfg.book = !sideCfg.book; saveSide(); applySide(true); });
  btnChip.addEventListener('click', () => { sideCfg.chip = !sideCfg.chip; saveSide(); applySide(true); });
  periodBar.appendChild(sideSep);
  periodBar.appendChild(btnBook);
  periodBar.appendChild(btnChip);
  body.classList.add('chart-body');
  if (panelHead) {
    panelHead.classList.add('chart-panel-head');
    const acts = el('div', 'chart-head-acts');
    acts.appendChild(codeInput);
    acts.appendChild(addBtn);
    acts.appendChild(info);
    acts.appendChild(periodBar);
    panelHead.appendChild(acts);
  } else {
    const head = el('div', 'chart-head');   // 兜底：拿不到标题栏时仍放内容区顶部
    head.appendChild(codeInput);
    head.appendChild(addBtn);
    head.appendChild(info);
    head.appendChild(periodBar);
    body.appendChild(head);
  }

  // 票号解析：兼容 600519 / 600519.SH / sh600519 / AAPL / 00700.HK
  const parseCode = (raw) => {
    let c = String(raw || '').trim().toUpperCase();
    if (!c) return '';
    if (/^\d{6}$/.test(c)) return c[0] === '6' || c[0] === '9' ? c + '.SH' : c + '.SZ';
    if (/^\d{5}$/.test(c)) return c + '.HK';
    return c;
  };
  let inputTimer = null;
  const goCode = () => {
    const c = parseCode(codeInput.value);
    if (!c) return;
    load(c, c);
  };
  // 输入自动加载（防抖 600ms）：输入票号自动显示情况
  codeInput.addEventListener('input', () => {
    clearTimeout(inputTimer);
    inputTimer = setTimeout(goCode, 600);
  });
  codeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { clearTimeout(inputTimer); goCode(); }
  });
  addBtn.addEventListener('click', () => { clearTimeout(inputTimer); goCode(); });

  // ---- 主体：左侧 canvas 图表 + 右侧栏（分时→五档盘口，K线→筹码分布） ----
  const main = el('div', 'chart-main');
  // 板块趋势视图（板块雷达单击板块时显示）：板块简介 + 近 N 日涨跌柱状图 + 成分股行情
  const sectorView = el('div', 'chart-sector');
  sectorView.style.display = 'none';
  const secHead = el('div', 'sec-head');
  const secIcon = el('span', 'sec-ico', '');
  const secTitle = el('span', 'sec-title', '');
  const secAvg = el('span', 'sec-avg', '');
  secHead.appendChild(secIcon);
  secHead.appendChild(secTitle);
  secHead.appendChild(secAvg);
  const secDesc = el('div', 'sec-desc', '');
  const secHistTitle = el('div', 'sec-hist-title', '近 N 日板块涨跌（每日快照入库）');
  const secHist = el('div', 'sec-hist', '');
  const secStkTitle = el('div', 'sec-stk-title', '板块成分股（点击查看个股K线）');
  const secStks = el('div', 'sec-stks', '');
  sectorView.appendChild(secHead);
  sectorView.appendChild(secDesc);
  sectorView.appendChild(secHistTitle);
  sectorView.appendChild(secHist);
  sectorView.appendChild(secStkTitle);
  sectorView.appendChild(secStks);
  body.appendChild(sectorView);
  const canvasWrap = el('div', 'chart-canvas-wrap');
  const canvas = document.createElement('canvas');
  canvas.className = 'chart-canvas';
  const ctx = canvas.getContext('2d');
  canvasWrap.appendChild(canvas);
  main.appendChild(canvasWrap);
  const side = el('div', 'chart-side');
  // 五档盘口（买1-5 / 卖1-5，同花顺式）
  const levels = el('div', 'chart-levels');
  const lvHead = el('div', 'lv-head');
  lvHead.appendChild(el('span', 'lv-title', '五档盘口'));
  const lvName = el('span', 'lv-name', '');
  lvHead.appendChild(lvName);
  const lvPrice = el('div', 'lv-price', '--');
  const lvSub = el('div', 'lv-sub', '');
  const lvRows = el('div', 'lv-rows');
  levels.appendChild(lvHead);
  levels.appendChild(lvPrice);
  levels.appendChild(lvSub);
  levels.appendChild(lvRows);
  side.appendChild(levels);
  // 筹码分布（日K/周K/月K 右侧显示，价格轴与主图对齐）
  const chip = el('div', 'chart-chip');
  const chipHead = el('div', 'lv-head');
  chipHead.appendChild(el('span', 'lv-title', '筹码分布'));
  chip.appendChild(chipHead);
  const chipCanvas = document.createElement('canvas');
  chipCanvas.className = 'chip-canvas';
  const chipCtx = chipCanvas.getContext('2d');
  chip.appendChild(chipCanvas);
  side.appendChild(chip);
  // ---- 侧栏开关（2026-10-14 用户要求：五档盘口 / 筹码分布 可以各自选择显示或隐藏）----
  // 分时页签用五档盘口、日K/周K/月K 用筹码分布（本来就按周期互斥），所以就是两个独立开关。
  // 两个都关掉后 canvas 自动占满宽度（ResizeObserver 盯着 canvasWrap，会自己重画到新宽度）。
  // ⚠ 显隐判断**统一收口到 applySide()**：原来散在 load() / 板块模式 / 初始化三处，
  //   加了开关后必须收口，否则"分时↔日K 来回切"或"刷新行情"会把用户的开关状态冲掉。
  // 键名带版本：开关语义变了就升版，旧值自动作废（不留半截旧状态）
  const SIDE_KEY = 'chart_side_v2';
  const sideCfg = { book: true, chip: true };
  try {
    const s0 = JSON.parse(localStorage.getItem(SIDE_KEY) || '{}');
    if (s0 && typeof s0 === 'object') { sideCfg.book = s0.book !== false; sideCfg.chip = s0.chip !== false; }
  } catch (e) { wbWarn(e) }
  const saveSide = () => { try { localStorage.setItem(SIDE_KEY, JSON.stringify(sideCfg)); } catch (e) { wbWarn(e) } };
  const applySide = (redraw) => {
    const narrow = body.classList.contains('chart-narrow');   // 窄面板(<560px)自动收起（否则图被挤成一条）
    const isMin = state.period === 'min';
    const wantBook = sideCfg.book && isMin;
    const wantChip = sideCfg.chip && !isMin;
    levels.style.display = (!narrow && wantBook) ? '' : 'none';
    chip.style.display = (!narrow && wantChip) ? '' : 'none';
    side.style.display = (!narrow && (wantBook || wantChip)) ? '' : 'none';
    // ⚠ 按钮 .on = **此刻真的显示着**（pref && 当前周期适用 && 面板不窄）：
    //   否则日K 页签下"盘口"亮着却没盘口栏，用户会以为按钮坏了。
    //   pref 与 eff 分开判断，是为了把"你开过、但这个页签不用它"讲清楚（见 title）。
    const mark = (b2, pref, eff, label, onlyMin) => {
      if (!b2) return;
      b2.classList.toggle('on', !!(eff && !narrow));
      let tail;
      if (!pref) tail = '　已收起，点一下显示';
      else if (narrow) tail = '　面板太窄（<560px）已自动收起，拉宽面板即恢复';
      else if (!eff) tail = onlyMin ? '　只在分时页签显示，切到分时即出现' : '　只在日K/周K/月K 页签显示';
      else tail = '　当前显示中，点一下收起';
      b2.title = label + tail;
    };
    mark(btnBook, sideCfg.book, wantBook, '五档盘口', true);
    mark(btnChip, sideCfg.chip, wantChip, '筹码分布', false);
    // redraw=false 用于"定义后立刻调一次"（那时 resizeCanvas 还没定义，碰它会 TDZ 报错）
    if (redraw !== false) requestAnimationFrame(() => { try { resizeCanvas(); } catch (e) { wbWarn(e) } });
  };
  applySide(false);
  main.appendChild(side);
  body.appendChild(main);
  // 操作提示从「占一行内容区」改成面板标题的悬停提示（省一行高度）
  if (panelHead) {
    const t = panelHead.querySelector('.panel-title');
    if (t) t.title = '点击板块雷达、选股建议里的任意股票即可联动此处\n滚轮缩放时间轴 · 按住拖拽平移 · 数据来自腾讯行情（已本地缓存）';
  }

  // 高分屏适配 + 自适应尺寸
  // ⚠ 关键（2026-09-21）：必须用 **offsetWidth/offsetHeight**（布局盒尺寸），不能用 getBoundingClientRect()——
  // canvas 是 flex 子项，rect 会带上"上一次画布尺寸"算出来的布局，首帧/面板刚布局完时量到的是旧的小尺寸，
  // 于是绘图缓冲区比面板小一圈，右下大片空白（图表像"没占满窗口"）。
  // 另外先把 canvas.width/height 归零，切断"布局尺寸 ← 画布尺寸"的回环，量到的才是真·可用空间。
  const resizeCanvas = () => {
    const pw = body.clientWidth || 0;
    body.classList.toggle('chart-narrow', pw > 0 && pw < 560);
    const cw0 = canvas.offsetWidth, chh0 = canvas.offsetHeight;
    if (!cw0 || !chh0) return;            // 面板还没量到尺寸：交给 ResizeObserver 下次回调
    const dpr = window.devicePixelRatio || 1;
    const bw = Math.round(cw0 * dpr), bh = Math.round(chh0 * dpr);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw; canvas.height = bh;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    const ccw = chipCanvas.offsetWidth, cch = chipCanvas.offsetHeight;
    if (ccw && cch && (chipCanvas.width !== Math.round(ccw * dpr) || chipCanvas.height !== Math.round(cch * dpr))) {
      chipCanvas.width = Math.round(ccw * dpr);
      chipCanvas.height = Math.round(cch * dpr);
      chipCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    draw();
  };
  // ResizeObserver：面板缩放时图表自适应（场景切换时断开）
  let ro = null;
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => {
      // 先归零缓冲区再量：量到的是 CSS 布局真值，画布尺寸不再反过来撑大布局
      const w0 = canvas.width, h0 = canvas.height;
      canvas.width = 0; canvas.height = 0;
      resizeCanvas();
      if (!canvas.width || canvas.width <= 10) { canvas.width = w0; canvas.height = h0; }   // 退化保护
    });
    ro.observe(canvasWrap);
    ro.observe(body);
  }
  window.addEventListener('resize', resizeCanvas);

  // ---- 数据加载 ----
  // 尺寸兜底：面板刚渲染时 canvas 可能没有布局尺寸（宽高为 0），draw 会直接 return；
  // 用 rAF 重试若干次等布局完成再画；rAF 在面板隐藏（display:none）时不触发，再用 setTimeout 兜底。
  const ensureDraw = () => {
    let n = 30;   // rAF 30 次 ≈ 480ms
    // 判定"尺寸就绪"也看画布缓冲区（和 draw 同一口径），避免 rect 与画布不一致时反复空转
    const ready = () => {
      const dpr = window.devicePixelRatio || 1;
      return canvas.width / dpr > 5 && canvas.height / dpr > 5;
    };
    const attempt = () => {
      if (ready()) { (typeof resizeCanvas === 'function' ? resizeCanvas : draw)(); return; }
      if (n-- > 0) requestAnimationFrame(attempt);
    };
    attempt();
    // 面板隐藏/延迟布局时 rAF 可能空转：定时器兜底强制重绘一次
    setTimeout(() => {
      if (ready() && state.kline.length) (typeof resizeCanvas === 'function' ? resizeCanvas : draw)();
    }, 500);
  };

  // 记住最近一次 K线结果的腾讯代码（sh600519），供实时行情对齐
  let lastResCode = '';
  const resCodeOf = () => lastResCode;

  const applyData = (res) => {
    if (res && res.ok) {
      state.kline = res.kline || [];
      state.minute = res.minute || [];
      state.minDate = res.date || '';
      if (res.code) lastResCode = res.code;
      return true;
    }
    return false;
  };

  const load = async (code, name, quiet) => {
    state.code = code; state.name = name;
    infoCode.textContent = code; infoName.textContent = name;
    infoPrice.textContent = ''; infoPct.textContent = '';   // 等实时行情回来再填现价/涨跌
    state.loading = true;
    state.nShow = 70; state.viewEnd = 0;   // 切换股票重置缩放/平移
    // 个股模式：退出板块趋势视图（板块模式 = 主 canvas 画板块合成K线 + 底部信息区，见 showSectorTrend）
    if (sectorTrend) {
      sectorTrend = null;
      sectorView.style.display = 'none';
      body.classList.remove('chart-sector-mode');
      main.style.display = '';
      applySide();   // 恢复五档/筹码侧栏（含用户的开关状态）
      resizeCanvas();
    }
    // 记住「上一次看的票」（⟳ 刷新后默认显示这只）
    try { localStorage.setItem(LAST_KEY, JSON.stringify({ code, name })); } catch (e) { wbWarn(e) }
    const per = state.period === 'min' ? 'day' : state.period;
    const isMin = state.period === 'min';
    // 侧栏显隐统一走 applySide()（五档盘口 / 筹码分布 各有开关，见该函数）
    applySide();
    // quiet（盘中 30 秒静默刷新）⇒ 不调暗画布、不清 realtime，避免每 30 秒闪一下
    if (!quiet) {
      canvas.style.opacity = 0.4;
      state.realtime = null;   // 换股票先清掉上一只的实时行情，避免"昨收"基准线用错标的
    }
    // 1) 先画本地持久缓存（秒开，不联网；重启/重开面板不白屏）
    //    ⚠ 分时模式**跳过缓存**：分时图要"昨收"基准线，缓存里的日K可能是很多天前的旧数据
    //    （实测 000823 缓存停在 2026-09-08，导致分时 25 元、昨收线却在 16.53，整张图对不上）。
    if (!isMin) {
      try {
        const cached = await K.kline.latest(code, per);
        if (cached && cached.kline && cached.kline.length) {
          applyData(cached);
          ensureDraw();
        }
      } catch (e) { wbWarn(e) }
    }
    // 2) 后台拉最新（腾讯接口，成功后写库；网络失败不清空已有缓存）
    //    分时周期 force=true：日K 必须取最新（既要当天日期，也要正确的昨收），不能吃缓存
    try {
      const res = await K.kline.history(code, per, 120, isMin);
      if (res && res.ok) {
        applyData(res);
      } else if (!state.kline.length) {
        state.kline = []; state.minute = [];
      }
    } catch (e) { wbWarn(e) }
    // 3) 分时 + 实时行情一起更新标题（现价/涨跌）
    try {
      const q = await K.quote.realtime([code]);
      if (q && q.ok && q.quotes) {
        const qq = q.quotes[(resCodeOf() || code)];
        if (qq) {
          state.realtime = qq;   // 分时图的"昨收"基准线取这里的 preclose（交易所口径，最准）
          infoCode.textContent = code;
          infoName.textContent = name;
          infoPrice.textContent = qq.price;
          infoPct.textContent = (Number(qq.pct) > 0 ? '+' : '') + qq.pct + '%';
          const qc = mktColor(qq.chg);   // A股红涨绿跌：现价与涨跌幅同色
          infoPrice.style.color = qc; infoPct.style.color = qc;
          renderLevels(qq);   // 五档盘口 + 现价/涨跌
        }
      }
    } catch (e) { wbWarn(e) }
    state.loading = false;
    canvas.style.opacity = 1;
    ensureDraw();
  };

  // ---- 五档盘口渲染（买1-5 / 卖1-5，同花顺式） ----
  const renderLevels = (q) => {
    const fmtP = (v) => (v == null || v === '' || isNaN(Number(v))) ? '--' : Number(v).toFixed(2);
    lvName.textContent = q.name || '';
    lvPrice.textContent = fmtP(q.price);
    lvPrice.style.color = mktColor(q.chg);
    const chgTxt = q.pct != null ? ((Number(q.pct) > 0 ? '+' : '') + q.pct + '%') : '--';
    const chgAmt = q.chg != null ? ((Number(q.chg) > 0 ? '+' : '') + q.chg) : '';
    lvSub.textContent = [q.open != null ? '开 ' + fmtP(q.open) : '', q.high != null ? '高 ' + fmtP(q.high) : '', q.low != null ? '低 ' + fmtP(q.low) : ''].filter(Boolean).join('  ') + (chgTxt !== '--' ? '  ·  ' + chgTxt + (chgAmt ? ' (' + chgAmt + ')' : '') : '');
    lvSub.style.color = mktColor(q.chg);
    lvRows.innerHTML = '';
    const maxVol = Math.max(1, ...(q.ask || []).map(a => Number(a[1]) || 0), ...(q.bid || []).map(b => Number(b[1]) || 0));
    // 卖（上方，绿色）
    (q.ask || []).forEach((a, i) => {
      const row = el('div', 'lv-row lv-ask');
      const tag = el('span', 'lv-tag', '卖' + (i + 1));
      const pr = el('span', 'lv-px', fmtP(a[0]));
      const bar = el('div', 'lv-bar-wrap');
      const barIn = el('div', 'lv-bar', '');
      barIn.style.width = Math.round((Number(a[1]) || 0) / maxVol * 100) + '%';
      bar.appendChild(barIn);
      const qty = el('span', 'lv-qty', String(a[1] || ''));
      row.appendChild(tag); row.appendChild(pr); row.appendChild(bar); row.appendChild(qty);
      lvRows.appendChild(row);
    });
    // 现价分隔行
    const mid = el('div', 'lv-row lv-mid');
    mid.appendChild(el('span', 'lv-tag', '—'));
    mid.appendChild(el('span', 'lv-px', fmtP(q.price)));
    mid.appendChild(el('span', 'lv-bar-wrap', ''));
    mid.appendChild(el('span', 'lv-qty', chgTxt !== '--' ? chgTxt : ''));
    lvRows.appendChild(mid);
    // 买（下方，红色）
    (q.bid || []).forEach((b, i) => {
      const row = el('div', 'lv-row lv-bid');
      const tag = el('span', 'lv-tag', '买' + (i + 1));
      const pr = el('span', 'lv-px', fmtP(b[0]));
      const bar = el('div', 'lv-bar-wrap');
      const barIn = el('div', 'lv-bar', '');
      barIn.style.width = Math.round((Number(b[1]) || 0) / maxVol * 100) + '%';
      bar.appendChild(barIn);
      const qty = el('span', 'lv-qty', String(b[1] || ''));
      row.appendChild(tag); row.appendChild(pr); row.appendChild(bar); row.appendChild(qty);
      lvRows.appendChild(row);
    });
  };
  renderLevels({});   // 初始占位（显隐由上面的 applySide() 定：初始日K → 显示筹码、隐藏五档）

  const setPeriod = (key) => {
    // 板块趋势模式：板块K线是成分股等权合成的日K，只有 day 周期；点其它周期直接忽略（不切回个股）
    if (sectorTrend) {
      if (key === 'day') {
        Object.keys(periodBtns).forEach(k => periodBtns[k].classList.toggle('on', k === 'day'));
      }
      return;
    }
    state.period = key;
    state.nShow = 70; state.viewEnd = 0;   // 切换周期重置缩放/平移
    Object.keys(periodBtns).forEach(k => periodBtns[k].classList.toggle('on', k === key));
    load(state.code, state.name);
  };

  // ---- 绘图 ----
  const fmt = (v) => Number(v).toFixed(2);

  // ---- 筹码分布（右侧，价格轴与主图对齐） ----
  const drawChip = (start, end, minP, maxP) => {
    if (chip.style.display === 'none' || state.period === 'min') return;
    const W = chipCanvas.clientWidth, H = chipCanvas.clientHeight;
    if (!W || !H) return;
    chipCtx.clearRect(0, 0, W, H);
    const padT = 22, mainH = Math.round(H * 0.58);
    const L = 48;                     // 价格档数
    const rows = state.kline;
    if (!rows || !rows.length) return;
    const opens = rows.map(r => Number(r[1]));
    const closes = rows.map(r => Number(r[2]));
    const highs = rows.map(r => Number(r[3]));
    const lows = rows.map(r => Number(r[4]));
    const vols = rows.map(r => Number(r[5]));
    const span = (maxP - minP) || 1;
    const bins = new Array(L).fill(0);
    for (let i = start; i <= end; i++) {
      const lo = lows[i], hi = highs[i], cl = closes[i], v = vols[i] || 0;
      if (hi <= lo) {
        const k = Math.max(0, Math.min(L - 1, Math.floor((cl - minP) / span * L)));
        bins[k] += v;
        continue;
      }
      const seg = v / (hi - lo);
      const k0 = Math.max(0, Math.floor((lo - minP) / span * L));
      const k1 = Math.min(L - 1, Math.floor((hi - minP) / span * L));
      for (let k = k0; k <= k1; k++) {
        const pLow = minP + span * k / L;
        const pHigh = minP + span * (k + 1) / L;
        const ov = Math.max(0, Math.min(hi, pHigh) - Math.max(lo, pLow));
        bins[k] += ov * seg;
      }
    }
    const bmax = Math.max(...bins, 1);
    const priceAxisW = 42, plotW = Math.max(10, W - priceAxisW - 6);
    // 网格（与主图 6 档对齐）
    chipCtx.strokeStyle = 'rgba(139,147,167,0.12)';
    chipCtx.fillStyle = '#8b93a7';
    chipCtx.textAlign = 'right';
    for (let i = 0; i <= 5; i++) {
      const p = maxP - span * i / 5;
      const yy = padT + (i / 5) * mainH;
      chipCtx.beginPath(); chipCtx.moveTo(0, yy); chipCtx.lineTo(plotW, yy); chipCtx.stroke();
      chipCtx.fillText(p.toFixed(2), W - 4, yy + 3);
    }
    // 筹码柱（从右向左延伸）
    const binH = mainH / L;
    for (let k = 0; k < L; k++) {
      const v = bins[k];
      if (!v) continue;
      const yk = padT + k * binH;
      const w = Math.max(1, (v / bmax) * plotW);
      chipCtx.fillStyle = 'rgba(79,140,255,0.5)';
      chipCtx.fillRect(plotW - w, yk, w, Math.max(1, binH - 1));
    }
  };

  // 计算均线
  const sma = (arr, n) => {
    return arr.map((_, i) => {
      if (i < n - 1) return null;
      let s = 0;
      for (let j = i - n + 1; j <= i; j++) s += arr[j];
      return s / n;
    });
  };
  // MACD（12,26,9）
  const macd = (closes) => {
    const ema = (n) => {
      const out = [closes[0]];
      const k = 2 / (n + 1);
      for (let i = 1; i < closes.length; i++) out.push(closes[i] * k + out[i - 1] * (1 - k));
      return out;
    };
    const e12 = ema(12), e26 = ema(26);
    const dif = closes.map((_, i) => e12[i] - e26[i]);
    const dea = [dif[0]];
    const k = 2 / 10;
    for (let i = 1; i < dif.length; i++) dea.push(dif[i] * k + dea[i - 1] * (1 - k));
    const hist = dif.map((v, i) => (v - dea[i]) * 2);
    return { dif, dea, hist };
  };

  const draw = () => {
    // ⚠ 绘图尺寸一律从**画布缓冲区**换算（canvas.width / dpr），不再 getBoundingClientRect()：
    // 画布尺寸由 resizeCanvas 按布局盒设定，这里再量一次布局只会引入"旧尺寸"，右下会留出空白。
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.width / dpr, H = canvas.height / dpr;
    if (!W || !H || W < 5 || H < 5) {
      // 尺寸未就绪：延迟自愈重绘一次（面板刚布局/切场景时）
      setTimeout(() => {
        if (canvas.width / (window.devicePixelRatio || 1) > 5 && (state.kline.length || state.minute.length)) draw();
      }, 300);
      return;
    }
    ctx.clearRect(0, 0, W, H);
    ctx.font = '10px system-ui, sans-serif';

    if (state.period === 'min') { drawMinute(W, H); return; }
    drawKline(W, H);
  };

  // ---- 分时图 ----
  const drawMinute = (W, H) => {
    // ⚠ 2026-10-13 修「分时图鼠标信息是错的/显示的是日期」：
    //   canvas.onmousemove 是**属性**，切周期时不会自动失效 —— 分时以前没有自己的处理器，
    //   日K 那次 drawKline 装上的处理器会一直残留，并按"日K 槽位"把鼠标 x 换成下标，
    //   于是鼠标停在 11:35 却读到 34 个交易日前的 2026-06-04 那根日K的 开/高/低/收。
    //   这里先清掉，再由下面的分时专用处理器接管。
    canvas.onmousemove = null;
    // ⚠ 2026-10-13：腾讯分时数据带 15:01–15:30 的"盘后固定价格交易"尾巴（实测 267 行、末行 1530），
    //   若按行号均匀铺进 09:30–15:00 的横轴：右侧会出现一条不动的平线（价格不变、量不增）、
    //   刻度与十字光标也整体左移。这里只保留正常交易时段（09:30–11:30 / 13:00–15:00）。
    const rowsAll = state.minute;
    const rowsKept = rowsAll.filter(r => { const t = String(r).split(' ')[0]; return t >= '0930' && t <= '1500'; });
    const rows = rowsKept.length ? rowsKept : rowsAll;
    if (!rows.length) {
      ctx.fillStyle = '#8b93a7';
      ctx.textAlign = 'center';
      ctx.fillText('暂无分时数据（可能休市或美股）', W / 2, H / 2);
      return;
    }
    const prices = rows.map(r => Number(r.split(' ')[1]));
    const vols = rows.map(r => Number(r.split(' ')[2]));
    const maxP = Math.max(...prices), minP = Math.min(...prices);
    // 昨收基准价优先级：① 实时行情的 preclose（交易所口径，最准）→ ② 日K最后一根的收盘价
    // ⚠ 不能用 kline[length-1][3]：腾讯字段是 [date, open, close, high, low, vol]，[3] 是**最高价**；
    //   而且日K缓存可能停在多天前，会画出一条和分时价完全不搭的"昨收"线（用户报"显示的是错的"）。
    const rtPre = Number(state.realtime && state.realtime.preclose);
    const kLast = state.kline.length ? state.kline[state.kline.length - 1] : null;
    let preclose = (isFinite(rtPre) && rtPre > 0) ? rtPre
      : (kLast ? Number(kLast[2]) : 0);
    if (!(preclose > 0)) preclose = prices[0] || 0;
    const padL = 56, padR = 12, padT = 14, padB = 20;
    const cw = W - padL - padR, ch = H - padT - padB;
    const span = Math.max(maxP - minP, Math.abs(preclose - minP), Math.abs(maxP - preclose), 0.01);
    const top = Math.max(maxP, preclose) + span * 0.1;
    const bottom = Math.min(minP, preclose) - span * 0.1;
    const y = (p) => padT + (top - p) / (top - bottom) * ch;

    // 背景网格 + 昨收线
    const preY = y(preclose);          // 2026-10-13：昨收标注要和刻度数字"去重"，位置得先算出来
    ctx.strokeStyle = 'rgba(139,147,167,0.15)';
    ctx.fillStyle = '#8b93a7';
    ctx.textAlign = 'right';
    for (let i = 0; i <= 4; i++) {
      const p = top + (bottom - top) * i / 4;
      ctx.beginPath(); ctx.moveTo(padL, y(p)); ctx.lineTo(W - padR, y(p)); ctx.stroke();
      // ⚠ 与"昨收 xx.xx"同一水平线的那个刻度数字跳过：昨收线本来就落在某个刻度上，
      //   两个数上下紧贴（实测 昨收 25.83 下面叠着 25.83），用户报"重叠"。
      if (Math.abs(y(p) - preY) < 13) continue;
      ctx.fillText(p.toFixed(2), padL - 4, y(p) + 3);
    }
    // 昨收基准线
    ctx.strokeStyle = '#8b93a7'; ctx.setLineDash([4, 3]);
    ctx.beginPath(); ctx.moveTo(padL, preY); ctx.lineTo(W - padR, preY); ctx.stroke();
    ctx.setLineDash([]);
    // 昨收标注：抬高 2px 与虚线拉开（刻度数字已跳过，不再重叠）；左侧空间不够时自动右移，避免被画布裁掉
    const preTxt = '昨收 ' + preclose.toFixed(2);
    const preW = ctx.measureText(preTxt).width;
    ctx.fillText(preTxt, Math.max(preW + 4, padL - 4), preY - 5);
    // 均价线（累计成交额/累计量）
    const cumAmount = [], cumVol = [];
    let a = 0, v = 0;
    rows.forEach(r => {
      const p2 = r.split(' ');
      a += Number(p2[3] || 0); v += Number(p2[2] || 0);
      cumAmount.push(a); cumVol.push(v);
    });
    const avg = prices.map((_, i) => cumVol[i] > 0 ? cumAmount[i] / cumVol[i] / 100 : prices[i]);
    // 价格线
    ctx.strokeStyle = '#4f8cff'; ctx.lineWidth = 1.2; ctx.beginPath();
    prices.forEach((p, i) => {
      const x = padL + i / (rows.length - 1) * cw;
      i === 0 ? ctx.moveTo(x, y(p)) : ctx.lineTo(x, y(p));
    });
    ctx.stroke();
    // 均价线
    ctx.strokeStyle = '#e8b339'; ctx.lineWidth = 1; ctx.beginPath();
    avg.forEach((p, i) => {
      const x = padL + i / (rows.length - 1) * cw;
      i === 0 ? ctx.moveTo(x, y(p)) : ctx.lineTo(x, y(p));
    });
    ctx.stroke();
    // 底部成交量（红绿按价格涨跌）
    const vmax = Math.max(...vols, 1);
    const vh = 40;
    prices.forEach((p, i) => {
      const x = padL + i / (rows.length - 1) * cw;
      const hv = (vols[i] / vmax) * vh;
      ctx.fillStyle = p >= preclose ? 'rgba(229,72,77,0.5)' : 'rgba(46,189,133,0.5)';
      ctx.fillRect(x - cw / rows.length / 2, padT + ch - hv, Math.max(1, cw / rows.length - 1), hv);
    });
    // 时间轴：按**真实分钟**定位（不再均匀 5 等分）—— 分时数据里没有午休那 90 分钟，
    // 均匀铺会让 11:30 / 13:30 这类刻度漂掉（11:30 实际在第 45% 处，均分却在 40%）
    // ⚠ 2026-10-14 修两个显示 bug（用户报"分时图右下时间重叠、卡不见"）：
    //   ① 旧写法把"还没到的时点"回退到最后一根 ⇒ 10:30/11:30/13:30/14:30/15:00 五个标签
    //      全叠在同一 x 上（右下角糊成 "10:1?10:30"）⇒ 没到的时点**直接不画**；
    //   ② 首/尾标签中心对齐会各自越界一半被裁（"卡不见"）⇒ 夹在 [padL, W-padR] 内；
    //   ③ 再挡一道最小间距，任何两个标签都不许叠在一起（窄面板同理）。
    ctx.fillStyle = '#8b93a7'; ctx.textAlign = 'center';
    const times = ['09:30', '10:30', '11:30', '13:30', '14:30', '15:00'];
    let lastLbl = -1e9;
    times.forEach((tl) => {
      const xi = rows.findIndex(r => String(r).split(' ')[0] >= tl.replace(':', ''));
      if (xi < 0) return;                                   // 该时点还没到（数据没走到）⇒ 不画
      const x = padL + xi / Math.max(1, rows.length - 1) * cw;
      const tw = ctx.measureText(tl).width;
      const xc = Math.max(padL + tw / 2 + 2, Math.min(W - padR - tw / 2 - 2, x));   // 首尾不越界
      if (xc - lastLbl < tw + 14) return;                   // 与上一个标签太近 ⇒ 跳过（防重叠）
      ctx.fillText(tl, xc, padT + ch + 14);
      lastLbl = xc;
    });

    // ---- 分时十字光标（横轴是"分钟下标"，不是日K槽位；信息按分时口径：时间/价/均/涨跌/量）----
    canvas.onmousemove = (e) => {
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      if (mx < padL || mx > W - padR) { draw(); return; }
      const i = Math.max(0, Math.min(rows.length - 1, Math.round((mx - padL) / cw * (rows.length - 1))));
      draw();
      const px = padL + i / (rows.length - 1) * cw;
      const p = prices[i];
      ctx.strokeStyle = 'rgba(139,147,167,0.55)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(px, padT); ctx.lineTo(px, padT + ch); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(padL, y(p)); ctx.lineTo(W - padR, y(p)); ctx.stroke();
      const tRaw = String(rows[i]).split(' ')[0] || '';
      const hhmm = tRaw.length >= 4 ? tRaw.slice(0, 2) + ':' + tRaw.slice(2, 4) : tRaw;
      const diff = preclose > 0 ? (p - preclose) / preclose * 100 : 0;
      const txt = hhmm + '  价 ' + p.toFixed(2) + '  均 ' + (avg[i] || p).toFixed(2) +
        '  ' + (diff >= 0 ? '+' : '') + diff.toFixed(2) + '%  量 ' + vols[i];
      const tw = ctx.measureText(txt).width + 14;
      const bx = Math.min(W - tw - 6, 8);
      ctx.fillStyle = 'rgba(20,24,36,0.92)';
      ctx.fillRect(bx, 2, tw, 18);
      ctx.fillStyle = p >= preclose ? UP : DOWN;
      ctx.textAlign = 'left';
      ctx.fillText(txt, bx + 7, 14);
      // 底部时间药丸：鼠标在哪一分钟，一眼看到时间（与日K的日期药丸同一位置）
      const dw = ctx.measureText(hhmm).width + 10;
      const dbx = Math.max(padL, Math.min(W - padR - dw, px - dw / 2));
      ctx.fillStyle = 'rgba(79,140,255,0.92)';
      ctx.fillRect(dbx, padT + ch + 3, dw, 14);
      ctx.fillStyle = '#fff'; ctx.textAlign = 'center';
      ctx.fillText(hhmm, dbx + dw / 2, padT + ch + 13.5);
    };
  };

  // ---- K线图（蜡烛 + 均线 + 成交量 + MACD） ----
  const drawKline = (W, H) => {
    const rows = state.kline;
    if (!rows.length) {
      ctx.fillStyle = '#8b93a7'; ctx.textAlign = 'center';
      ctx.fillText('暂无K线数据（可能代码无效或美股）', W / 2, H / 2);
      return;
    }
    // 解析 [date, open, close, high, low, volume]
    const dates = rows.map(r => String(r[0]));
    const opens = rows.map(r => Number(r[1]));
    const closes = rows.map(r => Number(r[2]));
    const highs = rows.map(r => Number(r[3]));
    const lows = rows.map(r => Number(r[4]));
    const vols = rows.map(r => Number(r[5]));
    const N = rows.length;

    // 布局：主图 58% / 成交量 14% / MACD 22%
    // padT 从 22 提到 40：顶部留出一条专属"信息条"空间给十字光标浮层（浮层盒占 y=2..20），
    // 否则浮层会压住最高一条 Y 轴刻度。整体下移后把 MACD 底部留白从 22 收到 16 抵消，总高不变。
    let padL = 44;
    const padR = 14, padT = 40;   // 左边距默认 44＝价格轴标签宽度 + 少量留白（贴窗口左沿）；下一段按实际数字再自适应
    // ⚠ 改 padL 必须同步改下面滚轮/拖动里的 padL2（L5425），否则鼠标定位会整体错位
    const mainH = Math.round(H * 0.58);
    const volH = Math.round(H * 0.14);
    const macdTop = padT + mainH + 16;
    const macdH = H - macdTop - 12;   // 只留时间轴那一行 12px → 量能(MACD)图贴到面板最下面（用户："量能图对齐最下面"）
    // 左边距自适应：按最长价格文本实测宽度收紧（4 位价如 "1234.56" 自动加宽，不会把标签压出画布）。
    // 这里用原始高低价的粗估宽度（真正的 maxP 要等下面统计算完，且还要加 8% 余量，量级一致）。
    const priceGuess = Math.max.apply(null, highs.concat(lows, [1]));
    padL = Math.max(36, Math.min(78, Math.ceil(ctx.measureText(priceGuess.toFixed(2)).width) + 10));
    const cw = W - padL - padR;
    // 时间轴缩放：nShow = 显示的根数（滚轮 30~250），viewEnd = 可视窗口最后根下标
    let nShow = Math.max(10, Math.min(N, Math.round(state.nShow) || 70));
    // 可视窗口起点（受平移影响，保证不越界）
    let start = Math.max(0, Math.min(N - nShow, (state.viewEnd || 0) - nShow + 1));
    start = Math.max(0, start);
    if (start + nShow > N) { start = N - nShow; }
    const end = start + nShow - 1;          // 最后一根下标（含）
    const slotW = cw / nShow;
    const candleW = Math.max(1, slotW * 0.62);

    const ma5 = sma(closes, 5), ma10 = sma(closes, 10), ma20 = sma(closes, 20);
    const { dif, dea, hist } = macd(closes);

    // 价格范围（含均线）
    let minP = Infinity, maxP = -Infinity;
    for (let i = start; i <= end; i++) {
      minP = Math.min(minP, lows[i]); maxP = Math.max(maxP, highs[i]);
      [ma5[i], ma10[i], ma20[i]].forEach(v => { if (v != null) { minP = Math.min(minP, v); maxP = Math.max(maxP, v); } });
    }
    if (minP === Infinity) { minP = 0; maxP = 1; }
    const pad = (maxP - minP) * 0.08 || 0.5;
    minP -= pad; maxP += pad;
    drawChip(start, end, minP, maxP);
    const y = (p) => padT + (maxP - p) / (maxP - minP) * mainH;
    const x = (i) => padL + (i - start + 0.5) * slotW;

    // 网格 + 价格轴
    ctx.strokeStyle = 'rgba(139,147,167,0.12)';
    ctx.fillStyle = '#8b93a7'; ctx.textAlign = 'right';
    for (let i = 0; i <= 5; i++) {
      const p = maxP - (maxP - minP) * i / 5;
      ctx.beginPath(); ctx.moveTo(padL, y(p)); ctx.lineTo(W - padR, y(p)); ctx.stroke();
      ctx.fillText(p.toFixed(2), padL - 4, y(p) + 3);
    }
    // 时间轴：常规刻度压成 MM-DD（13 个刻度也不会挤成一片），**最新那个交易日用完整 YYYY-MM-DD**
    // （用户："日期显示全一点"）；间距由**实测字宽**决定（不再用固定的 80px 猜）。
    ctx.textAlign = 'center';
    ctx.fillStyle = '#8b93a7';
    const dateH = padT + mainH + 12;
    const shortDate = (d) => {
      const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || ''));
      return m ? m[1] + '-' + m[2] + '-' + m[3] : String(d || '');
    };
    const lblW = ctx.measureText('00-00').width;
    const slotStep = Math.max(1, Math.ceil((lblW + 14) / Math.max(slotW, 1)));   // 字宽 + 14px 间隙 → 不重叠
    // 居中画日期，但**夹在画布内**——最新那天在最右侧，完整日期居中会溢出右边界
    const dateTick = (i, y2, full) => {
      const txt = shortDate(dates[i]);
      ctx.textAlign = 'center'; ctx.fillStyle = full ? '#c3cad9' : '#8b93a7';
      const tx = Math.max(padL + 1, Math.min(W - padR - 1 - ctx.measureText(txt).width / 2, x(i)));
      ctx.fillText(txt, tx, y2);
    };
    // 刻度位置：按实测字宽定间距（留 22px 防重叠），并且**强制补上最后一根（最新那个交易日）的日期**——
    // 步进循环多半落不到 end 上，那样"最新交易日"就永远没有标签（用户：最新日应该显示出来）。
    // 最后一格要放完整日期（更宽），所以把它的占位宽度也算进防重叠判断里。
    const need = lblW + 22;
    const ticks = [];
    for (let i = start; i <= end; i += slotStep) {
      while (ticks.length && x(i) - x(ticks[ticks.length - 1]) < need) ticks.pop();
      ticks.push(i);
    }
    if (!ticks.length || ticks[ticks.length - 1] !== end) {
      // 最新日期用完整格式，宽度约为 "00-00" 的 1.9 倍 → 左邻刻度要让开
      const fullNeed = Math.ceil(ctx.measureText('0000-00-00').width) / 2 + 26;
      while (ticks.length && x(end) - x(ticks[ticks.length - 1]) < fullNeed) ticks.pop();
      ticks.push(end);
    }
    ticks.forEach(i => dateTick(i, dateH, i === end));

    // 蜡烛
    for (let i = start; i <= end; i++) {
      const up = closes[i] >= opens[i];
      const col = up ? UP : DOWN;
      const cx = x(i);
      ctx.strokeStyle = col; ctx.fillStyle = col;
      // 影线
      ctx.beginPath();
      ctx.moveTo(cx, y(highs[i])); ctx.lineTo(cx, y(lows[i]));
      ctx.stroke();
      // 实体
      const o = y(opens[i]), c = y(closes[i]);
      ctx.fillRect(cx - candleW / 2, Math.min(o, c), candleW, Math.max(1, Math.abs(c - o)));
    }
    // 均线
    const drawMA = (arr, color) => {
      ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.beginPath();
      let started = false;
      for (let i = start; i <= end; i++) {
        if (arr[i] == null) continue;
        if (!started) { ctx.moveTo(x(i), y(arr[i])); started = true; }
        else ctx.lineTo(x(i), y(arr[i]));
      }
      ctx.stroke();
    };
    drawMA(ma5, '#f0b90b');
    drawMA(ma10, '#4f8cff');
    drawMA(ma20, '#e5484d');

    // 成交量
    const vmax = Math.max(...vols.slice(start, end + 1), 1);
    ctx.textAlign = 'right'; ctx.fillStyle = '#8b93a7';
    ctx.fillText('VOL', padL - 4, padT + mainH + 22);
    for (let i = start; i <= end; i++) {
      const up = closes[i] >= opens[i];
      const hv = (vols[i] / vmax) * volH;
      const cx = x(i);
      ctx.fillStyle = up ? 'rgba(229,72,77,0.55)' : 'rgba(46,189,133,0.55)';
      ctx.fillRect(cx - candleW / 2, padT + mainH + 18 + (volH - 6 - hv), candleW, hv);
    }

    // MACD 指标名：旧写法 textAlign='right' + x=padL-4，而左侧留白只有 ~18px，
    // 装不下 "MACD(12,26,9)" 的宽度 ⇒ 右半截探进绘图区、压住 MACD 柱。
    // 现在改为画在绘图区内左上角，并先铺一层底色把柱线压掉，保证任何缩放下都清晰。
    const macdLabel = 'MACD(12,26,9)';
    const mlw = ctx.measureText(macdLabel).width;
    ctx.fillStyle = 'rgba(13,16,23,0.92)';
    ctx.fillRect(padL + 2, macdTop + 1, mlw + 8, 13);
    ctx.fillStyle = '#8b93a7'; ctx.textAlign = 'left';
    ctx.fillText(macdLabel, padL + 6, macdTop + 11);
    const mvals = [...hist.slice(start, end + 1), ...dif.slice(start, end + 1), ...dea.slice(start, end + 1)].map(v => Math.abs(v));
    const mmax = Math.max(...mvals, 0.01);
    const my = (v) => macdTop + 14 + (mmax - v) / (mmax * 2) * (macdH - 18);
    // 零轴
    ctx.strokeStyle = 'rgba(139,147,167,0.3)';
    ctx.beginPath(); ctx.moveTo(padL, my(0)); ctx.lineTo(W - padR, my(0)); ctx.stroke();
    // 柱
    for (let i = start; i <= end; i++) {
      const hv = hist[i];
      const cx = x(i);
      ctx.fillStyle = hv >= 0 ? 'rgba(229,72,77,0.7)' : 'rgba(46,189,133,0.7)';
      const yy0 = my(0), yy1 = my(hv);
      ctx.fillRect(cx - candleW / 2, Math.min(yy0, yy1), candleW, Math.max(1, Math.abs(yy1 - yy0)));
    }
    // DIF / DEA 线
    ctx.strokeStyle = '#f0b90b'; ctx.lineWidth = 1; ctx.beginPath();
    let difStarted = false;
    for (let i = start; i <= end; i++) {
      if (dif[i] == null) continue;
      if (!difStarted) { ctx.moveTo(x(i), my(dif[i])); difStarted = true; }
      else ctx.lineTo(x(i), my(dif[i]));
    }
    ctx.stroke();
    ctx.strokeStyle = '#4f8cff'; ctx.beginPath();
    let deaStarted = false;
    for (let i = start; i <= end; i++) {
      if (dea[i] == null) continue;
      if (!deaStarted) { ctx.moveTo(x(i), my(dea[i])); deaStarted = true; }
      else ctx.lineTo(x(i), my(dea[i]));
    }
    ctx.stroke();

    // 十字光标（只在非拖动时显示）
    canvas.onmousemove = (e) => {
      if (dragState.dragging) return;
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const idx = start + Math.floor((mx - padL) / slotW);
      if (idx < start || idx > end || mx < padL || mx > W - padR) { draw(); return; }
      draw();
      ctx.strokeStyle = canvasFg(0.25); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x(idx), padT); ctx.lineTo(x(idx), padT + mainH); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(padL, y(closes[idx])); ctx.lineTo(W - padR, y(closes[idx])); ctx.stroke();
      // 信息框
      const up = closes[idx] >= opens[idx];
      ctx.fillStyle = 'rgba(20,24,36,0.92)';
      const txt = dates[idx] + '  开' + fmt(opens[idx]) + ' 高' + fmt(highs[idx]) +
        ' 低' + fmt(lows[idx]) + ' 收' + fmt(closes[idx]) + ' 量' + vols[idx];
      const tw = ctx.measureText(txt).width + 14;
      const bx = Math.min(W - tw - 6, 8);
      ctx.fillRect(bx, 2, tw, 18);
      ctx.fillStyle = up ? UP : DOWN;
      ctx.textAlign = 'left';
      ctx.fillText(txt, bx + 7, 14);
      // 底部时间轴：在光标同一列贴一个"日期药丸"，直接把光标那根的日期标出来
      //（这样十字光标不用回到顶部信息条里找日期，鼠标在哪天一眼就看到）
      if (state.period !== 'min') {
        const dtxt = shortDate(dates[idx]);
        const dw = ctx.measureText(dtxt).width + 10;
        let dbx = x(idx) - dw / 2;
        dbx = Math.max(padL, Math.min(W - padR - dw, dbx));
        ctx.fillStyle = 'rgba(79,140,255,0.92)';
        ctx.fillRect(dbx, padT + mainH + 3, dw, 14);
        ctx.fillStyle = '#fff';
        ctx.textAlign = 'center';
        ctx.fillText(dtxt, dbx + dw / 2, padT + mainH + 13.5);
      }
    };
  };

  // ---- 时间轴交互：滚轮缩放 + 拖动平移 ----
  const dragState = { dragging: false, lastX: 0, lastY: 0 };
  // 滚轮缩放：nShow 在 30~250 之间，围绕鼠标位置缩放（保持指针下K线不动）
  canvas.addEventListener('wheel', (e) => {
    if (state.period === 'min' || !state.kline.length) return;
    e.preventDefault();
    const N = state.kline.length;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    // 当前可视窗口
    const curN = Math.max(10, Math.min(N, Math.round(state.nShow) || 70));
    let start = Math.max(0, Math.min(N - curN, (state.viewEnd || 0) - curN + 1));
    if (start + curN > N) start = N - curN;
    const padL2 = 44, cw2 = rect.width - padL2 - 14;   // ⚠ 必须与 drawKline 的 padL 一致
    const slotW2 = cw2 / curN;
    // 鼠标指向的 K线下标
    const hoverIdx = start + Math.floor((mx - padL2) / slotW2);
    // 缩放比例：向上放大（减少根数），向下缩小（增加根数）
    const factor = e.deltaY > 0 ? 1.15 : 0.87;
    let nextN = Math.round(curN * factor);
    nextN = Math.max(30, Math.min(250, nextN));
    nextN = Math.min(nextN, N);
    // 保持 hoverIdx 对应的 K线位置不变：新的窗口起点
    const ratio = (hoverIdx - start) / curN;
    let newStart = Math.round(hoverIdx - ratio * nextN);
    newStart = Math.max(0, Math.min(N - nextN, newStart));
    state.nShow = nextN;
    state.viewEnd = newStart + nextN - 1;
    draw();
  }, { passive: false });
  // 拖动平移：按住左键拖拽，可视窗口跟随移动
  canvas.addEventListener('mousedown', (e) => {
    if (state.period === 'min' || !state.kline.length) return;
    dragState.dragging = true;
    dragState.lastX = e.clientX;
    canvas.style.cursor = 'grabbing';
    e.preventDefault();
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragState.dragging || state.period === 'min' || !state.kline.length) return;
    const N = state.kline.length;
    const curN = Math.max(10, Math.min(N, Math.round(state.nShow) || 70));
    const rect = canvas.getBoundingClientRect();
    const cw2 = rect.width - 62 - 14;
    // 水平位移 → K线根数偏移（向右拖 = 看更早，向左拖 = 看更新）
    const dx = e.clientX - dragState.lastX;
    const slotW2 = cw2 / curN;
    const nShift = Math.round(-dx / Math.max(slotW2, 1));
    let end2 = (state.viewEnd || 0) + nShift;
    end2 = Math.max(curN - 1, Math.min(N - 1, end2));
    state.viewEnd = end2;
    dragState.lastX = e.clientX;
    draw();
  });
  window.addEventListener('mouseup', () => {
    if (dragState.dragging) {
      dragState.dragging = false;
      canvas.style.cursor = '';
    }
  });

  // ---- 板块趋势视图：板块雷达单击板块 → 本面板显示板块简介 + 近 N 日涨跌 + 成分股行情 ----
  // 数据来源：板块每日快照（sector_daily 表，每日首次打开时由板块雷达写入）→ 画历史柱状图；
  //           板块内成分股行情由 board 渲染器随事件带过来（quotes），点击成分股 → 切回个股K线
  // ---- 等权合成板块K线（2026-09-23）：成分股日K → 板块指数K线 ----
  // 做法：以"首日收盘=1000"为基准，之后每日指数 = 前日指数 × (1 + 当日成分股等权平均涨跌幅)；
  //       OHLC 各自按同口径合成（板块开盘/最高/最低 = 前日指数 × (1 + 当日成分股对应值的等权涨跌)）。
  //       停牌/未上市票当日无数据则自动不参与该日平均；成交量取当日成分股之和。
  // 输入 rowsMap: { code: [date,open,close,high,low,vol][] }；输出同个股K线形状，可直接喂 drawKline。
  const synthSectorKline = (rowsMap) => {
    const codes = Object.keys(rowsMap || {}).filter(c => (rowsMap[c] || []).length);
    if (!codes.length) return [];
    const byCode = {};
    codes.forEach(c => {
      const m = {};
      (rowsMap[c] || []).forEach(r => {
        if (r && r[0]) m[r[0]] = { o: +r[1], c: +r[2], h: +r[3], l: +r[4], v: +r[5] || 0 };
      });
      byCode[c] = m;
    });
    const dateSet = {};
    codes.forEach(c => Object.keys(byCode[c]).forEach(d => { dateSet[d] = 1; }));
    const dates = Object.keys(dateSet).sort();
    if (dates.length < 5) return [];
    const out = [];
    const prevClose = {};   // 每票上一交易日收盘（算涨跌幅用）
    let idx = 1000;
    dates.forEach(d => {
      let pSum = 0, oSum = 0, hSum = 0, lSum = 0, pN = 0, vSum = 0;
      codes.forEach(c => {
        const r = byCode[c][d];
        if (!r) return;
        const pc = prevClose[c];
        if (pc) { pSum += r.c / pc - 1; oSum += r.o / pc - 1; hSum += r.h / pc - 1; lSum += r.l / pc - 1; pN++; }
        prevClose[c] = r.c;
        vSum += r.v;
      });
      if (!pN) {   // 首日（无前收）或当日全停牌：输出基准K线，指数不动
        out.push([d, +idx.toFixed(2), +idx.toFixed(2), +idx.toFixed(2), +idx.toFixed(2), Math.round(vSum)]);
        return;
      }
      const po = idx * (1 + oSum / pN);
      const pc2 = idx * (1 + pSum / pN);
      const ph = idx * (1 + hSum / pN);
      const pl = idx * (1 + lSum / pN);
      out.push([d, +po.toFixed(2), +pc2.toFixed(2), +ph.toFixed(2), +pl.toFixed(2), Math.round(vSum)]);
      idx = pc2;
    });
    return out;
  };

  const showSectorTrend = async (detail) => {
    if (!body.isConnected) return;
    const { sector, market, quotes } = detail || {};
    if (!sector) return;
    sectorTrend = { sector, market, quotes };
    // ★ 板块模式（2026-09-23）：主 canvas 画「等权合成板块K线」（与个股一样的蜡烛图 + 缩放平移交互），
    //   底部保留信息区（简介 + 近N日柱状 + 成分股列表）。合成K线写入 kline_cache（key=sector:<市场>:<板块id>），
    //   重开/再点秒显，不联网。
    body.classList.add('chart-sector-mode');
    main.style.display = '';          // 显示主图
    side.style.display = 'none';      // 板块无五档/筹码侧栏
    sectorView.style.display = '';    // 底部信息区
    const name = sector.name || sector.id || '';
    secIcon.textContent = sector.icon || '';
    secTitle.textContent = name;
    secDesc.textContent = sector.desc || '';
    secStks.innerHTML = '';
    // 腾讯行情键转换（sh600519）与股票全代码（600519.SH）
    const toTk2 = (code) => {
      const c = String(code || '').trim().toUpperCase();
      if (!c) return '';
      if (c.endsWith('.SH')) return 'sh' + c.slice(0, -3);
      if (c.endsWith('.SZ')) return 'sz' + c.slice(0, -3);
      if (/^\d+$/.test(c)) return (c[0] === '6' || c[0] === '9' ? 'sh' : 'sz') + c;
      if (/^(SH|SZ|HK)\d+/.test(c)) return c.toLowerCase();
      return 'us' + c;
    };
    const fullCodeOf = (code) => {
      const c = String(code || '').trim().toUpperCase();
      if (/^\d{6}$/.test(c)) return (c[0] === '6' || c[0] === '9' ? c + '.SH' : c + '.SZ');
      if (/^\d{5}$/.test(c)) return c + '.HK';
      if (/^\d+$/.test(c)) return c + '.SH';
      return c;
    };
    // 板块今日平均涨跌（用带过来的成分股行情算；2026-09-23 起成分股已扩充至 30~40 只，不再截断 20）
    let avgSum = 0, avgN = 0;
    const stocks = sector.stocks || [];
    stocks.forEach(st => {
      const q = quotes && quotes[st.c] ? quotes[st.c] : (quotes && quotes[toTk2(st.c)] ? quotes[toTk2(st.c)] : null);
      if (q && q.pct != null) { avgSum += Number(q.pct); avgN++; }
    });
    const avg = avgN ? (avgSum / avgN) : null;
    secAvg.textContent = avg == null ? '--' : (avg > 0 ? '+' : '') + avg.toFixed(2) + '%';
    secAvg.className = 'sec-avg ' + (avg == null ? 'na' : (avg >= 0 ? 'up' : 'down'));
    secStkTitle.textContent = '板块成分股 ' + stocks.length + ' 只（点击查看个股K线）';
    // 成分股行情行（每行一排排：名称/代码 + 现价/涨跌 + 业务描述）
    stocks.forEach(st => {
      const q = quotes && quotes[st.c] ? quotes[st.c] : (quotes && quotes[toTk2(st.c)] ? quotes[toTk2(st.c)] : null);
      const row = el('div', 'sec-stk-row');
      const nm = el('span', 'sec-stk-name', st.name || st.c);
      const px = el('span', 'sec-stk-px', q && q.price != null ? String(q.price) : '--');
      const pct = el('span', 'sec-stk-pct', q && q.pct != null ? ((Number(q.pct) > 0 ? '+' : '') + q.pct + '%') : '--');
      if (q && q.pct != null) pct.style.color = mktColor(q.pct);
      const biz = el('span', 'sec-stk-biz', st.d || '');
      row.appendChild(nm); row.appendChild(px); row.appendChild(pct); row.appendChild(biz);
      const full = fullCodeOf(st.c);
      row.title = '查看 ' + (st.name || st.c) + ' 的K线';
      row.addEventListener('click', () => load(full || st.c, st.name || st.c));
      secStks.appendChild(row);
    });
    // 近 N 日板块涨跌柱状图（从 SQLite 每日快照读；当天数据由板块雷达写入）
    try {
      const hist = await K.sector.history(String(market != null ? market : 0), sector.id || '', 20);
      secHist.innerHTML = '';
      if (hist && hist.length) {
        const items = hist.slice().reverse();   // 旧→新
        const maxAbs = Math.max(...items.map(i => Math.abs(Number(i.payload && i.payload.avg) || 0)), 0.5);
        items.forEach(it => {
          const v = Number(it.payload && it.payload.avg) || 0;
          const bar = el('div', 'sec-hist-bar');
          const col = el('div', 'sec-hist-col ' + (v >= 0 ? 'up' : 'down'));
          col.style.height = Math.max(6, Math.abs(v) / maxAbs * 100) + '%';
          const d = el('div', 'sec-hist-date', String(it.date).slice(5));
          const val = el('div', 'sec-hist-val', (v > 0 ? '+' : '') + v.toFixed(2) + '%');
          bar.appendChild(col); bar.appendChild(d); bar.appendChild(val);
          secHist.appendChild(bar);
        });
        secHistTitle.textContent = '近 ' + items.length + ' 日板块涨跌（每日快照入库）';
      } else {
        secHistTitle.textContent = '近 N 日板块涨跌（暂无历史，今日起每日自动入库积累）';
      }
    } catch (e) { secHistTitle.textContent = '近 N 日板块涨跌（历史读取失败）'; }
    // ★ 板块合成K线（2026-09-23）：主 canvas 显示「等权合成板块指数」蜡烛图，与个股K线一样的交互（缩放/平移/MACD）。
    //   合成结果写入 kline_cache（key = sector:<市场>:<板块id>），本地缓存，重开/再点秒显不联网。
    //   仅细分板块（≤80 只）画合成K线；分类（把几个板块拼一起、往往数百只）不画——拉全量日K太慢没意义。
    try {
      const mk = market != null ? market : 0;
      const cacheKey = 'sector:' + mk + ':' + sector.id;
      const codes = (sector.stocks || []).map(s => s.c);
      if (codes.length > 80) {
        // 分类视图：只清掉上一只个股的残留图（信息区照常显示），不画合成K线
        state.kline = []; state.minute = [];
        ensureDraw();
      } else {
        // 板块雷达已拉过成分股实时行情（带 quotes 进来），但日K合成需要成分股日K线 —— 只在这里需要时拉。
        let rows = null;
        // 1) 先吃本地缓存（秒开）
        try {
          const cached = await K.kline.latest(cacheKey, 'day');
          if (cached && cached.ok && cached.kline && cached.kline.length >= 20) rows = cached.kline;
        } catch (e) { wbWarn(e) }
        // 2) 无缓存 → 分块批量拉成分股日K（batch 每批上限 24 只，板块 30~40 只拆两批）→ 等权合成 → 写缓存
        if (!rows) {
          // 拉网络要几秒：先清掉主图残留的「上一只个股K线」，避免板块模式下还挂着旧股票图
          state.kline = []; state.minute = [];
          ensureDraw();
          const rowsMap = {};
          for (let i = 0; i < codes.length; i += 20) {
            const chunk = codes.slice(i, i + 20);
            if (!chunk.length) continue;
            try {
              const res = await K.kline.batch(chunk, 120);
              if (res && res.ok && res.data) Object.assign(rowsMap, res.data);
            } catch (e) { wbWarn(e) }
          }
          rows = synthSectorKline(rowsMap);
          if (rows && rows.length) {
            try { await K.kline.cache(cacheKey, 'day', { ok: true, code: cacheKey, kline: rows, minute: [], date: '' }); } catch (e) { wbWarn(e) }
          }
        }
        // 3) 画主图：把合成K线喂给 state.kline，日K周期 + 默认缩放 70 根
        if (rows && rows.length) {
          state.kline = rows; state.minute = []; state.minDate = '';
          state.period = 'day'; state.nShow = 70; state.viewEnd = 0;
          state.realtime = null;
          Object.keys(periodBtns).forEach(k => periodBtns[k].classList.toggle('on', k === 'day'));
          infoCode.textContent = name + '（板块合成）';
          infoName.textContent = '';
          infoPrice.textContent = '';
          infoPct.textContent = '';
          chip.style.display = 'none'; levels.style.display = 'none';   // 板块合成K线无五档/筹码
          canvas.style.opacity = 1;
          ensureDraw();
        }
      }
    } catch (e) { wbWarn(e) }
  };

  // ---- 点击联动：A股行情面板/板块雷达点击股票 → 本面板切换 ----
  // 场景切换重建面板后旧 listener 仍挂在 window 上，用 isConnected 屏蔽已移除的实例
  window.addEventListener('stockSelect', (e) => {
    if (!body.isConnected) return;
    const { code, name } = e.detail || {};
    if (code) load(code, name || code);
  });
  // 板块雷达单击板块 → 本面板显示板块趋势（板块简介 + 历史柱状 + 成分股）
  window.addEventListener('sectorTrend', (e) => {
    if (!body.isConnected) return;
    showSectorTrend(e.detail || {});
  });

  // 初始加载：优先显示「上一次看的票」（localStorage）；没有才用自选第一只；再兜底茅台
  (async () => {
    try {
      const last = JSON.parse(localStorage.getItem(LAST_KEY) || 'null');
      if (last && last.code) { load(last.code, last.name || last.code); return; }
    } catch (e) { wbWarn(e) }
    try {
      const watch = await K.watch.list();
      if (watch && watch.length) { load(watch[0].code, watch[0].name || watch[0].code); return; }
    } catch (e) { wbWarn(e) }
    load('600519.SH', '贵州茅台');
  })();

  // ★2026-10-16（用户要求"非开盘的时间没必要一直刷新，只有开盘的时候才会"）：
  //   趋势看板原来**完全没有自动刷新** —— 只有"输代码 / 切周期 / 点别的面板的股票"才取数，盘中看着它是不动的。
  //   现在加一个**仅盘中**的静默刷新：每 30 秒重取当前票（分时+日K+现价），休市/周末/午休一次都不请求。
  //   quiet=true ⇒ 不把画布调暗、不清 realtime（否则每 30 秒闪一下、分时"昨收"基准线还会丢）。
  const chartBj = () => { const d = new Date(Date.now() + 8 * 3600e3); return { w: d.getUTCDay(), hm: d.getUTCHours() * 100 + d.getUTCMinutes() }; };
  const chartTrading = () => {
    const t = chartBj();
    return t.w !== 0 && t.w !== 6 && ((t.hm >= 915 && t.hm <= 1135) || (t.hm >= 1255 && t.hm <= 1505));
  };
  const chartTimer = setInterval(() => {
    if (chartStopped) return;
    if (!chartTrading()) return;                 // 休市：一次都不拉（数据就停在收盘口径，当固定分析面板看）
    if (document.hidden || !state.code) return;  // 页面不在前台也不拉
    load(state.code, state.name, true);
  }, 30000);

  // 场景隔离：切走场景时断开 ResizeObserver + 停掉盘中刷新
  // （window 事件与 stockSelect 由 isConnected 自愈）
  return () => {
    chartStopped = true;
    if (chartTimer) clearInterval(chartTimer);
    if (ro) { try { ro.disconnect(); } catch (e) { wbWarn(e) } }
  };
};

// ============ board：板块标准分类层（A股 / 美股 一一对应） ============
// 问题：A股 54 个板块（sector-data.js）与美股 54 个板块（us-sector-data.js）是两套**各写各的**名字，
//       同一个产业在两边叫法不同（A股「算力芯片」↔ 美股「AI算力·芯片」），用户无法对着看。
// 做法：给两边**共用一套分类骨架**（下面 15 个 CAT_DEFS，id 全局唯一、顺序固定）——
//       分类名按市场各用各的自然叫法（A股「信息技术·TMT」= 美股「科技·半导体」），
//       但**同一个 id 在两个市场里指的是同一件事**。切市场时分类位置一一对应。
// 口径：只做"归类 + 浏览"，**不改任何行情计算**——分类涨跌幅 = 其成员板块均值的再平均（未取到行情的板块自动剔除）。
// 细节：A股 54 / 美股 54 个板块，每个板块**只落进一个分类**，两个市场的 CAT_MAP 长度都必须 = 54（对不上会 console.warn）。
var CAT_DEFS = [
  { id: 'tech',    icon: '💻', label: '信息技术·TMT', labelUs: '科技·半导体', desc: '半导体全链（设计/制造/设备/材料/存储）、光通信、算力基础设施、软件与AI应用、云计算' },
  { id: 'digital', icon: '🌐', label: '数字新经济',    labelUs: '数字新经济',  desc: '数字货币、金融科技与支付、数据要素与AI平台' },
  { id: 'ce',      icon: '📱', label: '消费电子·终端', labelUs: '消费电子·硬件', desc: '消费电子与AI终端、精密传感器、硬件零部件' },
  { id: 'telecom', icon: '📡', label: '通信·电信',     labelUs: '通信·电信',    desc: '通信设备与光模块、电信运营商、宽带与5G/光纤基础设施' },
  { id: 'media',   icon: '🎬', label: '传媒游戏',      labelUs: '传媒·游戏',    desc: '游戏与发行、影视短剧、社交平台、流媒体、广告与娱乐平台' },
  { id: 'mfg',     icon: '⚙️', label: '高端制造·军工', labelUs: '高端制造·工业', desc: '工业母机、机器人自动化、国防军工、商业航天、低空经济' },
  { id: 'health',  icon: '💊', label: '医药健康',      labelUs: '医药健康',    desc: '创新药与CXO、医疗器械、医药商业与服务' },
  { id: 'fin',     icon: '🏦', label: '大金融',        labelUs: '金融',        desc: '银行、保险、券商与多元金融' },
  { id: 'estate',  icon: '🏗️', label: '地产建筑基建',  labelUs: '地产·建筑',    desc: '房地产开发、建材基建、一带一路出海工程、REITs' },
  { id: 'consume', icon: '🛒', label: '消费',          labelUs: '消费',        desc: '白酒食品饮料、家电家居、消费零售、文旅酒店与出行' },
  { id: 'agri',    icon: '🌾', label: '农业环保',      labelUs: '农业·环保',    desc: '农林牧渔、环保固废与再生' },
  { id: 'trans',   icon: '✈️', label: '交运物流',      labelUs: '交运物流',    desc: '交通运输、物流快递、航空机场' },
  { id: 'energy',  icon: '⛏️', label: '能源资源',      labelUs: '能源·资源',    desc: '石油天然气与油服、煤炭、有色金属、黄金贵金属、稀土小金属' },
  { id: 'power',   icon: '⚡', label: '公用电力·新能源', labelUs: '公用电力·新能源', desc: '火电水电核电与电网设备、光伏风电、储能与锂电池、氢能、新能源车' },
  { id: 'style',   icon: '💎', label: '风格·高股息',   labelUs: '风格·价值成长', desc: '红利高股息与价值股、成长股——不分行业，按"钱的偏好"归类' }
];
// A股 54 板块（sector-data.js）→ 分类（每个板块只出现一次，合计必须 = 54）
// 注：A股没有独立的「电信运营商」板块，它的通信业落点是 optics（📡 光通信·通信设备），
//     与美股 telecom（📡 通信·电信）同属「通信·电信」——这是两边**唯一名称相近却分处不同数据集**的一类。
var CAT_MAP_A = {
  tech:    ['chip', 'semi-eq', 'semimat', 'g3semi', 'mem', 'infra', 'app', 'cloud', 'xc'],
  digital: ['crypto'],
  ce:      ['ce', 'sensor'],
  telecom: ['optics'],
  media:   ['game', 'drama'],
  mfg:     ['machine', 'robot', 'defense', 'space', 'lowalt', 'manda', 'soe'],
  health:  ['pharma', 'cxo', 'meddev'],
  fin:     ['bank', 'broker'],
  estate:  ['realestate', 'beltroad'],
  consume: ['baijiu', 'home', 'consume', 'tourism'],
  agri:    ['agri', 'env'],
  trans:   ['transport'],
  energy:  ['energy', 'coal', 'chem', 'steel', 'rare', 'gold'],
  power:   ['power', 'powereq', 'solar', 'wind', 'h2', 'storage', 'battery', 'ssb', 'sodium', 'ev', 'adas'],
  style:   ['dividend']
};
// 美股 54 板块（us-sector-data.js）→ 同一套分类（合计必须 = 54）
var CAT_MAP_U = {
  tech:    ['semigpu', 'semieq', 'semidesign', 'software', 'cloudinfra', 'security', 'dataai', 'aiapp', 'mega'],
  digital: ['crypto', 'fintech'],
  ce:      ['consumertech', 'hardware'],
  telecom: ['telecom'],
  media:   ['social', 'streaming', 'media', 'gaming'],
  mfg:     ['industrial', 'robotics', 'military', 'space', 'diversified'],
  health:  ['bigpharma', 'biotech', 'medtech', 'healthcare'],
  fin:     ['banks', 'insurance', 'capmkt'],
  estate:  ['housing', 'reits'],
  consume: ['foodbev', 'consumer', 'retail', 'ecom', 'travel', 'airlines'],
  agri:    ['agri', 'recycling'],
  trans:   ['railshipping'],
  energy:  ['energy', 'oilservice', 'copper', 'materials', 'gold'],
  power:   ['utilities', 'powergrid', 'renewable', 'batteries', 'evcharge', 'autos'],
  style:   ['value', 'growth']
};
var CAT_MAP_BY_MARKET = [CAT_MAP_A, CAT_MAP_U];

// ============ board：板块分析（54 板块 + 点击进入成分股，腾讯实时行情） ============
// 默认展示 SECTOR_DATA 54 个板块（名称/图标/简介）；点击板块 → 展示该板块最多 20 只成分股实时行情；
// 板块内股票可点击 → 联动 K线图表面板；顶部提供搜索过滤 + 返回板块列表。
// ============ board：板块分析（A股 54 板块 + 点击进入成分股，腾讯实时行情） ============
// 特性：每板块显示实时涨跌幅（红绿）· 按涨跌排序（按钮切换升/降）· 板块列表/成分股切换 ·
//       拉过的行情写入 quote_cache 本地缓存，重开秒显。
function createBoardRenderer(body, opts, panelHead) {
  const K = window.app.stock;
  const datasets = (opts && opts.datasets) || [{
    label: '',
    sectors: (opts && opts.SECTORS) || (typeof SECTOR_DATA !== 'undefined' && Array.isArray(SECTOR_DATA) ? SECTOR_DATA : [])
  }];
  let SECTORS = datasets[0].sectors;         // 当前市场板块集（切换时更新）
  // 每个板块取多少只：**不再写死 20**——板块自己的列表是"人工核对过的高度相关个股"，
  // 有几个就显示几个（54 板块建议每板块 ≥20 只、上限 40）；分类视图则把所有成员板块拼起来去重，天然更多。
  const MAX_STOCKS = Infinity;
  const secStocks = (sec) => (sec && sec.stocks) || [];
  let disposed = false;                      // 场景隔离：切走场景后停止预载/刷新
  // ---- 工具条：返回 / 市场切换 / 排序 / 视图切换 / 搜索 → 统一放进「面板标题栏右侧」，
  //      内容区整块留给板块卡片。原来顶部那行「板块雷达」标题与面板标题重复，已删除；
  //      板块名与数量改由 sub 显示（挂在面板标题后面）。 ----
  const backBtn = el('button', 'bd-back', '‹ 板块');
  backBtn.style.display = 'none';
  const sub = el('span', 'bd-sub', SECTORS.length + ' 板块');
  // 行情时间横幅：✦ 让用户一眼看到"这是哪一天哪一刻的行情"（用户 2026-09-21 明确要求）
  let lastQuoteAt = 0, quoteFetching = false;
  const FRESH_ELS = [];
  const fmtClock = (t) => {
    if (!t) return '';
    const d = new Date(t);
    const p = (n) => (n < 10 ? '0' : '') + n;
    return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  };
  const paintFresh = () => {
    const txt = quoteFetching && !lastQuoteAt ? '行情 拉取中…'
      : (lastQuoteAt ? '行情 ' + fmtClock(lastQuoteAt) + '（最后刷新）' : '行情 --');
    FRESH_ELS.forEach(e => { e.textContent = txt; });
  };
  const noteQuoteAt = (t) => { lastQuoteAt = Math.max(lastQuoteAt, t || Date.now()); paintFresh(); };
  const freshTag = el('span', 'bd-fresh', '行情 --');
  FRESH_ELS.push(freshTag);
  const search = el('input', 'bd-search', '');
  search.placeholder = '搜索板块…';
  search.type = 'text';
  // 排序按钮：涨跌幅 高→低 / 低→高
  const sortBtn = el('button', 'bd-sort', '⇅ 涨跌排序');
  sortBtn.title = '按板块涨跌幅排序';
  // 切换按钮：板块列表 ⇄ 成分股（用户反馈不需要显式切换按钮，双击进成分股、‹ 板块 返回已足够）
  const refreshBtn = el('button', 'bd-refresh', '⟳');
  refreshBtn.title = '立即重新拉取所有板块实时行情（无视缓存）';
  // 分类切换：细分板块（现状 54 个）⇄ 标准分类（13 类，A股/美股一一对应）
  // 视图切换 = 一对互斥按钮（15 分类 / 54 板块）——比单个开关更直观：**当前在哪个视图，哪个是亮的**。
  var viewSeg = el('div', 'bd-seg');
  const segCat = el('button', 'bd-sort', CAT_DEFS.length + ' 板块');
  const segAll = el('button', 'bd-sort', SECTORS.length + ' 板块');
  segCat.title = CAT_DEFS.length + ' 个标准分类板块：A股与美股共用同一套分类骨架，同一个位置指同一件事（单击看该分类趋势、双击进分类看细分板块）';
  segAll.title = '原始的 ' + SECTORS.length + ' 个细分板块（单击看板块趋势、双击看成分股）';
  viewSeg.appendChild(segCat); viewSeg.appendChild(segAll);
  // 市场切换 tab（A股 / 美股），多数据集时显示
  const mktTabs = el('div', 'bd-mkttabs');
  datasets.forEach((ds, i) => {
    const t = el('button', 'bd-mkttab' + (i === 0 ? ' on' : ''), ds.label || ('市场' + (i + 1)));
    t.title = '切换到 ' + (ds.label || '市场');
    t.addEventListener('click', () => switchMarket(i));
    mktTabs.appendChild(t);
  });
  mktTabs.style.display = datasets.length > 1 ? '' : 'none';
  body.classList.add('bd-body');
  if (panelHead) {
    panelHead.classList.add('bd-panel-head');
    sub.classList.add('panel-sub');
    panelHead.appendChild(sub);
    panelHead.appendChild(freshTag);   // 紧跟副标题：一眼看到行情是哪天哪一刻的
    const acts = el('div', 'bd-head-acts');
    acts.appendChild(backBtn);
    acts.appendChild(mktTabs);
    acts.appendChild(viewSeg);
    acts.appendChild(refreshBtn);
    acts.appendChild(sortBtn);
    acts.appendChild(search);
    panelHead.appendChild(acts);
  } else {
    const head = el('div', 'bd-head');   // 兜底：拿不到标题栏时仍放内容区顶部
    head.appendChild(backBtn);
    head.appendChild(sub);
    head.appendChild(freshTag);
    head.appendChild(mktTabs);
    head.appendChild(viewSeg);
    head.appendChild(refreshBtn);
    head.appendChild(sortBtn);
    head.appendChild(search);
    body.appendChild(head);
  }
  const list = el('div', 'bd-list');
  body.appendChild(list);

  const toTk = (code) => {
    const c = String(code || '').trim().toUpperCase();
    if (!c) return '';
    if (c.endsWith('.SH')) return 'sh' + c.slice(0, -3);
    if (c.endsWith('.SZ')) return 'sz' + c.slice(0, -3);
    if (/^\d+$/.test(c)) return (c[0] === '6' || c[0] === '9' ? 'sh' : 'sz') + c;
    if (/^(SH|SZ|HK)\d+/.test(c)) return c.toLowerCase();   // 已带 A股/港股前缀(如 SH600519)
    return 'us' + c;   // 纯字母美股 ticker（SHOP/USB 等以 SH/US 开头也是美股，必须加 us 前缀）
  };

  let filter = '';
  let activeSector = null;
  let sortDesc = true;             // 排序方向：true=涨跌高→低，false=低→高
  let stockView = false;           // false=板块列表，true=成分股视图
  // 默认视图：挂了两个市场（A股+美股）就默认进「标准分类」——15 类骨架比 54 个板块名好读，
  // 且切市场时分类位置一一对应；单市场渲染器（usboard 等）没有"对应"可言，仍默认细分板块。
  let catMode = datasets.length > 1;   // 标准分类视图开关（🗂 分类 按钮随时切回 54 细分板块）
  let activeCat = null;            // 当前进入的分类（标准分类视图下）
  let quoteCache = {};             // sectorId -> { tk: {price,pct,chg} }
  let curMarket = 0;               // 当前市场数据集下标
  // 整体快照 localStorage key（按市场隔离）
  const lsKey = () => 'board_snap_v1_' + curMarket;

  const setSearch = () => { filter = search.value.trim().toLowerCase(); render(); };
  search.addEventListener('input', setSearch);
  sortBtn.addEventListener('click', () => { sortDesc = !sortDesc; render(); });
  refreshBtn.addEventListener('click', () => { refreshBtn.textContent = '⏳'; refreshBtn.disabled = true; preloadAll(true).then(() => { if (!disposed) { refreshBtn.textContent = '⟳'; refreshBtn.disabled = false; } }); });

  const fetchQuotes = async (codes) => {
    try {
      const res = await K.quote.realtime(codes);
      return (res && res.ok && res.quotes) ? res.quotes : {};
    } catch (e) { return {}; }
  };
  // 整体快照缓存（localStorage）：3 分钟内秒开、零网络请求；超时才后台并发刷新
  const CACHE_TTL = 3 * 60 * 1000;
  // SQLite 兜底缓存（quote_cache）：localStorage 快照缺失/异常时，从持久库恢复分板块行情
  const loadCachedQuotes = async () => {
    for (let i = 0; i < SECTORS.length; i++) {
      if (disposed) return;
      const sec = SECTORS[i];
      try {
        const cached = await K.quote.latest('sector:' + curMarket + ':' + sec.id);
        if (cached && typeof cached === 'object' && Object.keys(cached).length) {
          quoteCache[sec.id] = cached;
        }
      } catch (e) { wbWarn(e) }
    }
  };
  const loadAllCached = () => {
    try {
      const raw = localStorage.getItem(lsKey());
      if (raw) {
        const snap = JSON.parse(raw);
        if (snap && snap.quotes && typeof snap.quotes === 'object') {
          quoteCache = snap.quotes;
          // 从快照恢复也算"这批行情的时间"——否则重启秒开后横幅是空的（本次没发请求，但数据有明确时间戳）
          if (snap.ts && !lastQuoteAt) noteQuoteAt(snap.ts);
          return snap.ts || 0;
        }
      }
    } catch (e) { wbWarn(e) }
    return 0;
  };
  const saveAllCached = () => {
    try { localStorage.setItem(lsKey(), JSON.stringify({ ts: Date.now(), quotes: quoteCache })); }
    catch (e) { wbWarn(e) }
  };

  // （行情时间横幅的状态与 helper 见本函数上方 freshTag 定义处）
  const loadSectorQuotes = async (sec) => {
    if (disposed) return;
    const codes = (sec.stocks || []).map(s => s.c);
    if (!codes.length) return;
    const q = await fetchQuotes(codes);
    quoteCache[sec.id] = q;
    noteQuoteAt(Date.now());
    // 持久缓存（供重启秒开，key 带市场前缀避免 A股/美股冲突）
    try { await K.quote.cache('sector:' + curMarket + ':' + sec.id, q); } catch (e) { wbWarn(e) }
    if (activeSector && activeSector.id === sec.id) render();
  };
  // 板块平均涨跌幅（成分股已拉过行情才计算）
  const sectorAvg = (sec) => {
    const q = quoteCache[sec.id];
    if (!q) return null;
    const vals = [];
    (sec.stocks || []).forEach(st => {
      const x = q[toTk(st.c)];
      if (x && x.pct != null && isFinite(Number(x.pct))) vals.push(Number(x.pct));
    });
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  };
  // ---- 标准分类层：分类没有自己的行情，全部由成员板块现算 ----
  // 反查表：板块 id → 分类 id（按市场缓存，数据是静态的，只需建一次）
  let catOfMap = null, catOfMapFor = -1;
  const catOf = (sec) => {
    if (catOfMapFor !== curMarket) {
      catOfMap = {}; catOfMapFor = curMarket;
      const m = CAT_MAP_BY_MARKET[curMarket] || {};
      Object.keys(m).forEach(cid => (m[cid] || []).forEach(sid => { catOfMap[sid] = cid; }));
      const ids = {}; SECTORS.forEach(s => { ids[s.id] = 1; });
      // 自检：两边口径必须严丝合缝——漏挂的板块会从分类视图里彻底消失，多挂的引用不存在的板块
      const missing = SECTORS.filter(s => !catOfMap[s.id]).map(s => s.id);
      const extra = Object.keys(catOfMap).filter(id => !ids[id]);
      if (missing.length || extra.length) console.warn('[board] 分类映射对不上：未归类板块=' + missing.join(',') + ' ｜ 多余引用=' + extra.join(','));
    }
    return catOfMap[sec.id] || '';
  };
  const catDef = (cid) => CAT_DEFS.filter(c => c.id === cid)[0] || { id: cid, icon: '📁', label: cid, labelUs: cid, desc: '' };
  // 分类名：两个市场各用各的自然叫法（label = A股叫法，labelUs = 美股叫法，缺省回落到 label）。
  // 同名分类（如 通信·电信）两边一致，就只在 labelUs 省略。
  const CAT_LABEL = (c) => (curMarket === 1 ? (c.labelUs || c.label) : c.label);
  const CAT_OTHER = (c) => {
    const mine = CAT_LABEL(c), other = (curMarket === 1 ? c.label : (c.labelUs || c.label));
    return other === mine ? other + '（同名）' : other;   // 两边叫法一样时点明"同名"，避免用户以为没对应
  };
  // 分类成员板块（按 CAT_DEFS 顺序，未知分类丢弃）
  const catMembers = (cid) => (CAT_MAP_BY_MARKET[curMarket] || {})[cid] || [];
  // 分类涨跌幅 = 成员板块均值的再平均（没取到行情的板块自动剔除；一个都没取到返回 null）
  const catAvg = (cid) => {
    const vals = catMembers(cid).map(sid => {
      const sec = SECTORS.filter(s => s.id === sid)[0];
      return sec ? sectorAvg(sec) : null;
    }).filter(v => v != null);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  };
  // 分类成分股：把成员板块的票拼成一串，并带上所属板块（每只票仍是"板块×20"口径，不额外放宽）
  const catStocks = (cid) => {
    const out = [];
    catMembers(cid).forEach(sid => {
      const sec = SECTORS.filter(s => s.id === sid)[0];
      if (!sec) return;
      (sec.stocks || []).forEach(st => {
        if (out.some(x => x.c === st.c)) return;   // 同一只票在多个板块里出现时只留一次
        out.push({ c: st.c, d: st.d, _sec: sec.name });
      });
    });
    return out;
  };
  // 本地日期（YYYY-MM-DD，按电脑时区；A股收盘后快照归档为当天）
  const todayStr = () => {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  };
  // 板块每日快照（sector_daily 表）：打开时先读当天库 → 秒开、不重复全量拉；
  // 返回恢复的板块数（0 = 无快照）：只有「全部板块都有行情」才视为快照完整可免拉；
  // 不完整时调用方继续全量拉取补全（避免快照残缺 → 大量板块永远没有涨跌数字）
  const loadDailySnapshot = async () => {
    try {
      const data = await K.sector.getDaily(curMarket, todayStr());
      if (data && typeof data === 'object' && Object.keys(data).length) {
        let restored = 0;
        SECTORS.forEach(sec => {
          const snap = data[sec.id];
          if (snap && snap.quotes && typeof snap.quotes === 'object' && Object.keys(snap.quotes).length) {
            quoteCache[sec.id] = snap.quotes;
            restored++;
          }
        });
        if (restored) {
          saveAllCached();
          render();
        }
        return restored;
      }
    } catch (e) { wbWarn(e) }
    return 0;
  };
  const saveDailySnapshot = async () => {
    try {
      const snapshots = {};
      SECTORS.forEach(sec => {
        const q = quoteCache[sec.id];
        if (!q || !Object.keys(q).length) return;
        snapshots[sec.id] = {
          avg: sectorAvg(sec),
          quotes: q
        };
      });
      if (Object.keys(snapshots).length) {
        await K.sector.setDaily(curMarket, todayStr(), snapshots);
      }
    } catch (e) { wbWarn(e) }
  };
  // 启动：先画本地快照/缓存（秒开），新鲜则不重拉；过期则后台并发刷新
  // force=true（手动刷新按钮）：无视 3min TTL 无条件全量重拉
  const preloadAll = async (force) => {
    const snapTs = loadAllCached();
    let fresh = snapTs > 0 && (Date.now() - snapTs < CACHE_TTL);
    // 快照"新鲜"但数据不完整（有行情的板块数 < 板块总数）→ 不视为新鲜，自动补拉缺失板块
    if (fresh && !force) {
      const hasQuotes = Object.keys(quoteCache).filter(id => quoteCache[id] && Object.keys(quoteCache[id]).length).length;
      if (hasQuotes < SECTORS.length) fresh = false;
    }
    if (force) fresh = false;
    // localStorage 快照缺失/异常时，先从「当天板块每日快照」恢复（重启/隔天打开也秒开，不再全量拉）
    if (!fresh && !Object.keys(quoteCache).length) {
      const restored = await loadDailySnapshot();
      if (disposed) return;
      if (restored > 0 && restored >= SECTORS.length) {
        return;   // 当天快照完整 → 本次免全量拉（数据在 60s 自动刷新时更新）
      }
      // 快照缺失或不完整 → 继续走下面的全量拉取补全所有板块
    }
    // localStorage 快照缺失/异常时，从 SQLite 持久缓存兜底恢复（拉过一次就有）
    if (!fresh && !Object.keys(quoteCache).length) {
      await loadCachedQuotes();
    }
    if (disposed) return;
    render();
    if (fresh) return;   // 3 分钟内直接吃快照，不重复请求
    quoteFetching = true; paintFresh();   // 横幅进"拉取中…"态（拿 ⟳ 手动刷新时能看到）
    const all = [];
    SECTORS.forEach(sec => {
      (sec.stocks || []).forEach(st => {
        const tk = toTk(st.c);
        if (all.indexOf(tk) < 0) all.push(tk);
      });
    });
    const batches = [];
    for (let i = 0; i < all.length; i += 60) batches.push(all.slice(i, i + 60));
    const out = {};
    const CONC = 6;   // 6 路并发批量拉取（原为串行，几十个请求排队导致“一直加载中”）
    for (let b = 0; b < batches.length; b += CONC) {
      if (disposed) return;
      await Promise.all(batches.slice(b, b + CONC).map(async (batch) => {
        const q = await fetchQuotes(batch);
        Object.keys(q).forEach(k => { out[k] = q[k]; });
      }));
    }
    if (disposed) return;
    // 分板块回填 quoteCache + 持久缓存 + 当天每日快照（趋势看板历史）
    SECTORS.forEach(sec => {
      const m = {};
      (sec.stocks || []).forEach(st => {
        const tk = toTk(st.c);
        if (out[tk]) m[tk] = out[tk];
      });
      if (Object.keys(m).length) {
        quoteCache[sec.id] = m;
        try { K.quote.cache('sector:' + curMarket + ':' + sec.id, m); } catch (e) { wbWarn(e) }
      }
    });
    saveAllCached();
    await saveDailySnapshot();   // 写入当天板块快照（sector_daily 表）
    quoteFetching = false; noteQuoteAt(Date.now());   // 全量拉完 → 横幅打上"最后刷新"时间
    render();
  };

  // 板块列表视图（每板块显示涨跌幅 + 按涨跌排序）
  const renderSectors = () => {
    list.innerHTML = '';
    let secs = SECTORS.filter(s =>
      !filter || s.name.toLowerCase().includes(filter) || (s.desc || '').toLowerCase().includes(filter)
    );
    // 排序：有涨跌的按涨跌排，无数据的排最后
    secs = secs.map(s => ({ s, avg: sectorAvg(s) }))
      .sort((a, b) => {
        if (a.avg == null && b.avg == null) return 0;
        if (a.avg == null) return 1;
        if (b.avg == null) return -1;
        return sortDesc ? b.avg - a.avg : a.avg - b.avg;
      })
      .map(x => x.s);
    if (!secs.length) {
      list.appendChild(el('div', 'stat-sub', '没有匹配的板块。'));
      return;
    }
    secs.forEach(sec => {
      const avg = sectorAvg(sec);
      const card = el('div', 'bd-card');
      const icoBox = el('div', 'bd-ico-box');
      icoBox.appendChild(el('span', 'bd-ico', sec.icon || '📊'));
      card.appendChild(icoBox);
      card.appendChild(el('span', 'bd-name', sec.name));
      const pct = el('span', 'bd-avg ' + (avg == null ? 'na' : (avg >= 0 ? 'up' : 'down')),
        avg == null ? '·' : (avg >= 0 ? '+' : '') + avg.toFixed(2) + '%');
      card.appendChild(pct);
      card.appendChild(el('span', 'bd-cnt', String((sec.stocks || []).length) + ' 只'));
      // 涨跌方向色条（红涨绿跌，无数据灰）→ 让卡片一眼看出板块强弱
      const bar = el('div', 'bd-bar ' + (avg == null ? 'na' : (avg >= 0 ? 'up' : 'down')));
      card.appendChild(bar);
      card.title = (sec.desc || '') + (sec.us ? '\n' + sec.us : '') +
        '\n\n单击 → 左侧「趋势看板」看板块趋势（等权合成板块K线/简介/历史涨跌/成分股 ' + (sec.stocks || []).length + ' 只）\n双击 → 进入成分股明细';
      // 单击（250ms 防抖判双击）→ 板块趋势联动左侧趋势看板；双击 → 进入成分股视图
      let clickTimer = null;
      card.addEventListener('click', () => {
        if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; return; }   // 双击的第二次点击 → 交给 dblclick
        clickTimer = setTimeout(() => {
          clickTimer = null;
          if (disposed) return;
          window.dispatchEvent(new CustomEvent('sectorTrend', {
            detail: { sector: sec, market: curMarket, quotes: quoteCache[sec.id] || {} }
          }));
        }, 250);
      });
      card.addEventListener('dblclick', () => {
        if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; }
        openSector(sec);
      });
      list.appendChild(card);
    });
  };

  // 标准分类卡片视图（13 类；单击＝板块趋势、双击＝进该类板块列表）
  // 「标准分类」与「细分板块」是两种**排列方式**，卡片外形与操作手感完全一致，用户不用重新学。
  const renderCategories = () => {
    list.innerHTML = '';
    let cats = CAT_DEFS.map(c => ({
      c, avg: catAvg(c.id), members: catMembers(c.id),
      cnt: catMembers(c.id).reduce((n, sid) => {
        const sec = SECTORS.filter(s => s.id === sid)[0];
        return n + (sec ? (sec.stocks || []).length : 0);
      }, 0)
    }));
    if (filter) {
      cats = cats.filter(x => CAT_LABEL(x.c).toLowerCase().includes(filter) || (x.c.desc || '').toLowerCase().includes(filter));
    }
    cats.sort((a, b) => {
      if (a.avg == null && b.avg == null) return 0;
      if (a.avg == null) return 1;
      if (b.avg == null) return -1;
      return sortDesc ? b.avg - a.avg : a.avg - b.avg;
    });
    if (!cats.length) {
      list.appendChild(el('div', 'stat-sub', '没有匹配的分类。'));
      return;
    }
    cats.forEach(x => {
      const card = el('div', 'bd-card');
      const icoBox = el('div', 'bd-ico-box');
      icoBox.appendChild(el('span', 'bd-ico', x.c.icon));
      card.appendChild(icoBox);
      card.appendChild(el('span', 'bd-name', CAT_LABEL(x.c)));
      card.appendChild(el('span', 'bd-avg ' + (x.avg == null ? 'na' : (x.avg >= 0 ? 'up' : 'down')),
        x.avg == null ? '·' : (x.avg >= 0 ? '+' : '') + x.avg.toFixed(2) + '%'));
      card.appendChild(el('span', 'bd-cnt', x.members.length + ' 细分 · ' + x.cnt + ' 只'));
      card.appendChild(el('div', 'bd-bar ' + (x.avg == null ? 'na' : (x.avg >= 0 ? 'up' : 'down'))));
      card.title = x.c.desc + '\n对应另一市场：' + CAT_OTHER(x.c) +
        '\n\n单击 → 左侧「趋势看板」看分类趋势\n双击 → 进入分类，看它所包含的 ' + x.members.length + ' 个细分板块';
      let clickTimer = null;
      card.addEventListener('click', () => {
        if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; return; }
        clickTimer = setTimeout(() => {
          clickTimer = null;
          if (disposed) return;
          if (activeCat && activeCat.id === x.c.id) {
            window.dispatchEvent(new CustomEvent('sectorTrend', catTrendPayload(x.c.id)));
            return;
          }
          openCategory(x.c.id);
        }, 250);
      });
      card.addEventListener('dblclick', () => {
        if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; }
        openCategory(x.c.id);
      });
      list.appendChild(card);
    });
  };

  // 成分股视图（最多 20 只 + 实时行情，行式「一排排」：名称/现价/涨跌 + 业务覆盖 + 产业/题材/未来方向）
  // 个股级数据只有一句话业务描述（st.d）；产业信息/炒作题材/未来可能业务由板块级字段（name/desc/us）承接展示
  const renderStocks = (sec) => {
    list.innerHTML = '';
    const isCat = !!sec._catId;
    const stocks = isCat ? catStocks(sec._catId) : secStocks(sec);
    const qOf = (code) => (isCat ? (quoteCache['cat:' + curMarket + ':' + sec._catId] || {}) : (quoteCache[sec.id] || {}))[toTk(code)];
    const wrap = el('div', 'bd-stk-rows');
    stocks.forEach(st => {
      const q = qOf(st.c);
      const name = (q && q.name) || st.name || st.c;
      const row = el('div', 'bd-stk-row bd-sel');
      // 行首：名称 + 代码 + 现价 + 涨跌幅
      const head = el('div', 'bd-stk-rhead');
      head.appendChild(el('span', 'bd-stk-name', name));
      head.appendChild(el('span', 'bd-stk-code', st.c));
      const price = el('span', 'bd-stk-price', q && q.price != null ? q.price : '--');
      const pct = el('span', 'bd-stk-pct',
        q && q.pct != null ? (Number(q.pct) > 0 ? '+' : '') + q.pct + '%' : '--');
      pct.style.color = mktColor(pct.textContent);
      head.appendChild(price);
      head.appendChild(pct);
      row.appendChild(head);
      // 业务覆盖情况（个股一句话业务）
      if (st.d) row.appendChild(el('div', 'bd-stk-biz', '📌 业务覆盖：' + st.d));
      // 产业信息 / 炒作题材（板块级，行式标签呈现）；分类视图下额外标出该票属于哪个细分板块
      const tags = el('div', 'bd-stk-tags');
      tags.appendChild(el('span', 'bd-stk-tag', '🏭 ' + (isCat ? '板块：' + st._sec : '产业：' + (sec.name || ''))));
      if (!isCat) {
        if (sec.desc) tags.appendChild(el('span', 'bd-stk-tag', '🔥 题材：' + sec.desc));
        if (sec.us) tags.appendChild(el('span', 'bd-stk-tag future', '🔮 未来可能：' + sec.us));
      }
      row.appendChild(tags);
      row.title = (st.d || '') + '\n点击联动「趋势看板」看 K线';
      row.addEventListener('click', () => {
        window.dispatchEvent(new CustomEvent('stockSelect', {
          detail: { code: st.c, name: name }
        }));
      });
      wrap.appendChild(row);
    });
    list.appendChild(wrap);
    list.appendChild(el('div', 'stat-sub', isCat
      ? '分类内 ' + stocks.length + ' 只（各细分板块成员去重）· 点击任意行 → 联动「趋势看板」看分时/K线。'
      : '每只票一排排显示：名称/现价/涨跌 + 业务覆盖 + 产业/题材/未来方向。点击任意行 → 联动「趋势看板」看分时/K线。'));
  };

  const render = () => {
    if (disposed) return;
    // 板块列表视图：自适应网格（不限制每排几个，CSS auto-fill 按面板宽度自然排布，超长滚动）；成分股视图回退自适应流式网格
    list.classList.toggle('sectors-view', !stockView);
    list.classList.toggle('cats-view', catMode && !stockView);   // 分类卡片：细分板块数少，卡片收窄一点
    // 返回键：成分股 → 上一层（分类视图回分类列表 / 细分视图回板块列表）；分类列表 → 板块列表或分类根
    backBtn.style.display = (activeSector || (catMode && activeCat)) ? '' : 'none';
    backBtn.textContent = activeSector ? ('‹ ' + (catMode && activeCat ? CAT_LABEL(catDef(activeCat)) : '板块')) : '‹ 分类';
    // 视图按钮互斥高亮（清空搜索框时也走这里，所以状态一律在这里同步）
    segCat.classList.toggle('on', catMode);
    segAll.classList.toggle('on', !catMode);
    // 板块名 + 数量统一由 sub 显示（挂面板标题后面）；原来的内容区「板块雷达」标题已删，避免与面板标题重复
    if (mktTabs.children.length > 1) {
      for (let i = 0; i < mktTabs.children.length; i++) {
        mktTabs.children[i].classList.toggle('on', i === curMarket);
      }
    }
    if (stockView && activeSector) {
      sub.textContent = (catMode && activeCat ? CAT_LABEL(catDef(activeCat)) + ' · ' : '') +
        activeSector.name + ' · ' + (activeSector.stocks || []).length + ' 只成分股';
    } else if (catMode && activeCat) {
      const c = catDef(activeCat);
      sub.textContent = CAT_LABEL(c) + ' · ' + catMembers(activeCat).length + ' 个细分板块';
    } else if (catMode) {
      sub.textContent = CAT_DEFS.length + ' 大分类 · A股/美股一一对应 · 单击看分类 · 双击进分类';
    } else {
      sub.textContent = SECTORS.length + ' 板块 · 单击看板块趋势 · 双击进成分股';
    }
    sortBtn.style.display = stockView ? 'none' : '';
    if (activeSector && stockView) renderStocks(activeSector);
    else if (activeSector) renderSectors();
    else if (catMode) { if (activeCat) renderSectors(); else renderCategories(); }
    else renderSectors();
  };

  // 分类 → 左侧「趋势看板」的分类趋势视图（把成员板块的实时行情合并成板块趋势的数据形状）
  const catTrendPayload = (cid) => {
    const c = catDef(cid);
    const stocks = catStocks(cid);
    const q = {};
    const src = quoteCache['cat:' + curMarket + ':' + cid] || {};
    Object.keys(src).forEach(k => { q[k] = src[k]; });
    return {
      sector: {
        id: 'cat_' + cid,
        icon: c.icon,
        name: CAT_LABEL(c) + '（分类）',
        desc: c.desc + '｜本类含 ' + catMembers(cid).length + ' 个细分板块、' + stocks.length + ' 只成分股。',
        us: '对应另一市场：' + CAT_OTHER(c),
        stocks: stocks
      },
      market: curMarket,
      quotes: q
    };
  };

  // 进入某个分类：先渲染（行情未到先画空价），再补齐该分类里所有板块的行情
  const openCategory = async (cid) => {
    activeCat = cid;
    activeSector = null;
    stockView = false;
    render();
    const cacheKey = 'cat:' + curMarket + ':' + cid;
    const members = catMembers(cid);
    // 该分类里有票、但行情还没拉过的板块 → 需要补拉（正常情况下预载已覆盖，这里只兜底）
    const missing = members.filter(sid => {
      const sec = SECTORS.filter(s => s.id === sid)[0];
      return sec && (sec.stocks || []).length && !(quoteCache[sec.id] && Object.keys(quoteCache[sec.id]).length);
    });
    if (!quoteCache[cacheKey] || missing.length) await loadCategoryQuotes(cid);
    else render();
  };

  // 切换市场（A股 / 美股）：重置状态，预载新市场板块行情
  // ⚠ 分类视图下切市场**保留 activeCat**：同一个分类 id 在两边指同一件事，
  //   切过去正好看到"同类板块在另一个市场的叫法"，这就是「一一对应」的用法。
  const switchMarket = (i) => {
    if (disposed || i < 0 || i >= datasets.length || i === curMarket) return;
    curMarket = i;
    SECTORS = datasets[i].sectors;
    filter = ''; search.value = '';
    activeSector = null; stockView = false;
    quoteCache = {};     // 清空，切换后用新市场行情重新填充
    render();
    preloadAll();
  };

  const openSector = async (sec) => {
    activeSector = sec;
    stockView = true;          // 进入成分股视图
    render();
    if (!quoteCache[sec.id]) {
      list.appendChild(el('div', 'stat-sub', '正在加载 ' + (sec.stocks || []).length + ' 只成分股实时行情…'));
      await loadSectorQuotes(sec);
    } else {
      render();
    }
  };

  // 分类行情：把该分类下所有板块的票一次批量拉回，存成一条 'cat:<市场>:<分类id>' 缓存。
  // 只用于分类视图显示价格；**不写 sector_daily 快照**（那是板块口径的历史，分类现算即可，避免污染）。
  const loadCategoryQuotes = async (cid) => {
    if (disposed) return;
    const stocks = catStocks(cid);
    if (!stocks.length) return;
    const codes = [];
    stocks.forEach(st => { const tk = toTk(st.c); if (codes.indexOf(tk) < 0) codes.push(tk); });
    const batches = [];
    for (let i = 0; i < codes.length; i += 60) batches.push(codes.slice(i, i + 60));
    const out = {};
    const CONC = 6;
    for (let b = 0; b < batches.length; b += CONC) {
      if (disposed) return;
      await Promise.all(batches.slice(b, b + CONC).map(async (batch) => {
        const q = await fetchQuotes(batch);
        Object.keys(q).forEach(k => { out[k] = q[k]; });
      }));
    }
    if (disposed) return;
    quoteCache['cat:' + curMarket + ':' + cid] = out;
    // 顺手把各板块自己的缓存补上（分类视图里点进某个细分板块就不用再拉）
    catMembers(cid).forEach(sid => {
      const sec = SECTORS.filter(s => s.id === sid)[0];
      if (!sec) return;
      const m = {};
      (sec.stocks || []).forEach(st => { const tk = toTk(st.c); if (out[tk]) m[tk] = out[tk]; });
      if (Object.keys(m).length && !(quoteCache[sec.id] && Object.keys(quoteCache[sec.id]).length)) quoteCache[sec.id] = m;
    });
    saveAllCached();
    noteQuoteAt(Date.now());   // 分类视图的行情也算一次刷新（横幅跟着走）
    if (activeCat === cid || (activeSector && catOf(activeSector) === cid)) render();
  };

  // 视图切换：15 分类 ⇄ 54 板块（两个视图都从根开始，避免残留在上一个视图的层级里）
  const setCatMode = (v) => {
    catMode = !!v;
    activeCat = null; activeSector = null; stockView = false;
    filter = ''; search.value = '';
    render();
  };
  segCat.addEventListener('click', () => setCatMode(true));
  segAll.addEventListener('click', () => setCatMode(false));

  // 返回：一层一层退——成分股 →（分类视图：分类列表 / 细分视图：板块列表）
  backBtn.addEventListener('click', () => {
    if (activeSector) { activeSector = null; stockView = false; render(); return; }
    if (activeCat) { activeCat = null; render(); return; }
    catMode = false; render();
  });

  render();
  preloadAll();   // 后台预载所有板块行情
  // 盘中自动刷新：60s 周期，preloadAll 内部自行判断（3min TTL + 快照不完整自动补拉）；板块详情视图内不打扰
  // ★2026-10-15：**休市不再每 3 分钟重拉**（用户要求"不开盘就是固定面板"）。
  //   原来它收盘后照样按 TTL 全量重拉，而每次重拉会把 108 个板块键各写一行 ~10.5KB 进 `quote_cache`
  //   （PK 是 code+毫秒时间戳 ⇒ 只增不减）—— 那就是 `market.db` 涨到 165MB（其中 132MB 是垃圾）的源头。
  //   现在：交易时段才自动重拉；休市只在"当天还没存过快照"时补一次，之后冻住。
  const boardBjHM = () => { const d = new Date(Date.now() + 8 * 3600e3); const w = d.getUTCDay(); return { w, hm: d.getUTCHours() * 100 + d.getUTCMinutes() }; };
  const boardTrading = () => { const t = boardBjHM(); return t.w !== 0 && t.w !== 6 && ((t.hm >= 915 && t.hm <= 1135) || (t.hm >= 1255 && t.hm <= 1505)); };
  const boardSnapDay = () => { const d = new Date(Date.now() + 8 * 3600e3); return d.toISOString().slice(0, 10); };
  let boardClosedDay = '';        // 已经为哪一天存过"收盘快照"
  const autoRefresh = setInterval(() => {
    if (disposed || activeSector || (catMode && activeCat)) return;
    if (!boardTrading()) {
      // 休市：当天只补一次（拿到收盘口径就冻住）；`loadAllCached` 的快照还是今天的就完全不动
      const day = boardSnapDay();
      if (boardClosedDay === day) return;
      const snapTs = loadAllCached();
      if (snapTs && new Date(snapTs + 8 * 3600e3).toISOString().slice(0, 10) === day) { boardClosedDay = day; return; }
      boardClosedDay = day;
      preloadAll(true);
      return;
    }
    preloadAll();
  }, 60000);

  // 场景隔离：切走场景时停止后台预载与刷新（disposed 守卫）
  return () => { disposed = true; clearInterval(autoRefresh); };
};

renderers.board = (body, meta, panelHead) => createBoardRenderer(body, {
  datasets: [
    { label: 'A股', sectors: (typeof SECTOR_DATA !== 'undefined' && Array.isArray(SECTOR_DATA)) ? SECTOR_DATA : [] },
    { label: '美股', sectors: (typeof US_SECTOR_DATA !== 'undefined' && Array.isArray(US_SECTOR_DATA)) ? US_SECTOR_DATA : [] }
  ]
}, panelHead);

renderers.usboard = (body, meta, panelHead) => createBoardRenderer(body, { SECTORS: (typeof US_SECTOR_DATA !== 'undefined' && Array.isArray(US_SECTOR_DATA)) ? US_SECTOR_DATA : [] }, panelHead);
