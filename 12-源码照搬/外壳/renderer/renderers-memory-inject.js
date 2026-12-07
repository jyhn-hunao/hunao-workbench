// 渲染分区 · memory-inject（2026-12-07 · 超线拆分）
//
// 本组面板：mem-inject
// 从 renderers-memory.js 按面板边界整段切出：只为把单文件压到 1500 行红线以内，块内实现一行未改。
//
// ⚠ 本文件**不声明** var renderers = {}（那是 renderers.js 的活），只往上面挂 type；
// ⚠ 顶层声明一律 function，不用 const/let —— ⟳ 会带时间戳重复加载本文件，重复声明会直接报错；
// ⚠ 加载顺序：renderers.js 在前（建对象 + 共享 helper），本文件在后（挂 type）。
//
/* global el, renderers, wbWarn */
renderers['mem-inject'] = (body, meta, head) => {
  body.classList.add('meminj-body');
  body.innerHTML = '';

  const A = window.app && window.app.memInject;
  if (!A || typeof A.get !== 'function') {
    body.appendChild(el('div', 'meminj-empty', '这个宿主没有「注入台账」接口（preload / main 还是旧的）—— 重启一次工作台。'));
    return () => {};
  }

  const st = { data: null, sel: '', busy: false };
  let disposed = false;

  const bar = el('div', 'meminj-bar');
  const sum = el('div', 'meminj-sum', '读取中…');
  const bRefresh = el('button', 'meminj-btn', '刷新');
  bRefresh.type = 'button';
  bar.appendChild(sum);
  bar.appendChild(bRefresh);

  const qrow = el('div', 'meminj-qrow');
  const q = el('input', 'meminj-input');
  q.type = 'text';
  q.placeholder = '按一句话预览（留空 = 不带关键词）';
  const bPrev = el('button', 'meminj-btn', '重算');
  bPrev.type = 'button';
  qrow.appendChild(q);
  qrow.appendChild(bPrev);

  const list = el('div', 'meminj-list');
  const det = el('div', 'meminj-det');

  body.appendChild(bar);
  body.appendChild(qrow);
  body.appendChild(list);
  body.appendChild(det);

  // 1. 一条面板的键：场景 + 面板 + 类别（通道会话 panel 可能为空，得靠 kind 区分）
  function keyOf(it) { return it.kind + '|' + it.scene + '|' + it.panel; }

  // 2. 第二行只讲「注了多少、什么时候」；状态点已经表达过的不重复
  function metaText(it) {
    if (it.state === 'unbound') return '未绑定会话 · 场景 JSON 里没 sessionId ⇒ 这轮必然跳过';
    const bits = [];
    if (it.rounds) {
      bits.push(it.rounds + ' 轮');
      bits.push('今日 ' + it.today);
      bits.push('最后 ' + (it.lastAt || '—'));
      bits.push(it.chars + ' 字');
      if (it.lastMode === 'shadow') bits.push('shadow 未真注入');
    } else {
      bits.push('有绑定、没记录 —— 发一条消息再看');
    }
    if (it.state === 'err') bits.push('最近失败：' + String(it.lastErr || '看日志').slice(0, 40));
    return bits.join(' · ');
  }

  function rowOf(it) {
    const k = keyOf(it);
    const row = el('div', 'meminj-row' + (k === st.sel ? ' is-sel' : ''));
    const dot = el('span', 'meminj-dot is-' + (it.state || 'none'));
    const main = el('div', 'meminj-main');
    const l1 = el('div', 'meminj-l1');
    l1.appendChild(el('b', 'meminj-scene', it.scene));
    l1.appendChild(el('span', 'meminj-panel', it.kind === 'channel'
      ? (' · 通道' + (it.channel ? ' ' + it.channel : '') + '（' + (it.sessions || 1) + ' 个会话）')
      : (' · ' + (it.panel || '(无面板名)'))));
    main.appendChild(l1);
    main.appendChild(el('div', 'meminj-l2', metaText(it)));
    row.appendChild(dot);
    row.appendChild(main);
    row.title = it.title || '';
    row.addEventListener('click', () => { select(it); });
    return row;
  }

  function paintList() {
    list.innerHTML = '';
    const arr = (st.data && st.data.panels) || [];
    if (!arr.length) {
      list.appendChild(el('div', 'meminj-empty', '台账是空的：没有可注入的会话面板（先给场景 JSON 的 AI 面板绑 sessionId）。'));
      return;
    }
    arr.forEach((it) => list.appendChild(rowOf(it)));
  }

  function sumText(d) {
    const t = d.totals || {};
    const pl = d.plugin || {};
    const total = (t.panels || 0) + (t.channels || 0);
    return (pl.mode || '未登记') + (pl.installed ? '' : ' · 插件文件不在') + (pl.registered ? '' : ' · patch 未登记')
      + ' · 累计 ' + (t.rounds || 0) + ' 轮' + (t.errors ? ('（失败 ' + t.errors + '）') : '')
      + ' · 今日 ' + (t.today || 0)
      + ' · 有记录 ' + (t.active || 0) + '/' + total + ' 块';
  }

  // 3. 详情：分段 chips + 总量 + 全文（正文直接来自 dry-run，未做任何改写）
  function renderDetail(it, res) {
    det.innerHTML = '';
    if (!it) {
      det.appendChild(el('div', 'meminj-empty', '点上面任意一行，看这块面板此刻会注入哪些段、正文是什么。'));
      return;
    }
    const h = el('div', 'meminj-det-h');
    const t = el('div', 'meminj-det-t', it.scene + ' · ' + (it.kind === 'channel' ? ('通道 ' + (it.channel || '')) : it.panel) + ' · 此刻会注入');
    h.appendChild(t);
    if (res && res.ok !== false && res.text) {
      const bCopy = el('button', 'meminj-btn', '复制');
      bCopy.type = 'button';
      bCopy.addEventListener('click', () => {
        try {
          navigator.clipboard.writeText(String(res.text));
          bCopy.textContent = '已复制';
          setTimeout(() => { bCopy.textContent = '复制'; }, 1500);
        } catch (e) { wbWarn(e, 'memInject.copy'); }
      });
      h.appendChild(bCopy);
    }
    det.appendChild(h);

    if (res && res.ok === false) {
      det.appendChild(el('div', 'meminj-empty', '预览失败：' + String(res.err || '看命令行跑一次')));
      return;
    }
    if (!res || !res.text) {
      det.appendChild(el('div', 'meminj-empty', '这块面板此刻不会注入：场景记忆里没有 §〇 / 面板交接 / 人格卡 / 项目绑定，插件会直接退回原结果。'));
      return;
    }
    const chips = el('div', 'meminj-chips');
    (res.parts || []).forEach((p) => {
      const c = el('span', 'meminj-chip', p.label + ' ' + p.chars + ' 字');
      c.title = p.title + ' · ' + p.bytes + ' B';
      chips.appendChild(c);
    });
    det.appendChild(chips);
    det.appendChild(el('div', 'meminj-meta', '共 ' + res.chars + ' 字 / ' + ((res.bytes || 0) / 1024).toFixed(1) + ' KB'
      + (res.truncated ? ' · ⚠ 已按 4000 字上限截断' : ' · 未截断（上限 4000 字）')
      + (res.pin ? ' · 项目 ' + res.pin : '')));
    det.appendChild(el('pre', 'meminj-pre', res.text));
  }

  async function loadPreview(it) {
    det.innerHTML = '';
    det.appendChild(el('div', 'meminj-empty', '正在算这块面板此刻会注入什么…'));
    try {
      const res = await A.get({ preview: { scene: it.scene, panel: it.panel, query: String(q.value || '').trim() } });
      if (disposed || st.sel !== keyOf(it)) return;   // 期间换了选中，旧结果作废
      renderDetail(it, res);
    } catch (e) {
      wbWarn(e, 'memInject.preview');
      if (disposed || st.sel !== keyOf(it)) return;
      det.innerHTML = '';
      det.appendChild(el('div', 'meminj-empty', '预览失败：' + ((e && e.message) || e)));
    }
  }

  function select(it) {
    st.sel = keyOf(it);
    paintList();
    loadPreview(it);
  }

  // 4. 台账：只拉一次快照；默认选「最近注入过」的那块，打开抽屉就能看到正文
  async function load(autoSelect) {
    if (st.busy || disposed) return;
    st.busy = true;
    bRefresh.disabled = true;
    sum.textContent = '读取中…';
    try {
      const d = await A.get({});
      if (disposed) return;
      if (!d || d.ok === false) {
        st.data = null;
        list.innerHTML = '';
        list.appendChild(el('div', 'meminj-empty', '读台账失败：' + String((d && d.err) || '不知道原因')));
        sum.textContent = '读台账失败';
        return;
      }
      st.data = d;
      const arr = d.panels || [];
      // 选中项还在就保持（刷新不清选中），否则落回第一块有记录的
      if (st.sel && !arr.some((x) => keyOf(x) === st.sel)) st.sel = '';
      paintList();
      sum.textContent = sumText(d);
      if (autoSelect !== false && arr.length) {
        const cur = st.sel ? arr.filter((x) => keyOf(x) === st.sel)[0] : null;
        if (cur) renderDetail(cur, null);           // 不重算正文，保留已看过的内容
        else select(arr.filter((x) => x.state === 'ok' || x.state === 'warn')[0] || arr[0]);
      } else if (!arr.length) {
        renderDetail(null, null);
      }
    } catch (e) {
      wbWarn(e, 'memInject.load');
      sum.textContent = '读取失败';
      list.innerHTML = '';
      list.appendChild(el('div', 'meminj-empty', '读不到台账：' + ((e && e.message) || e)));
    } finally {
      st.busy = false;
      bRefresh.disabled = false;
    }
  }

  bRefresh.addEventListener('click', () => { load(true); });
  bPrev.addEventListener('click', () => {
    const it = ((st.data && st.data.panels) || []).filter((x) => keyOf(x) === st.sel)[0] || null;
    if (it) loadPreview(it); else if (st.data) load(true);
  });
  q.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter') return;
    ev.preventDefault();
    bPrev.click();
  });

  load(true);
  return () => { disposed = true; };
};

/* ══════════════════════════════════════════════════════════════════
   生活 · 内容源与说话配置（弹窗，2026-11-25）
   入口：生活场景「生活设置」卡（type=links，open=openLifeConfig），不常驻面板。
   用户不手填 JSON：源、额度、口味、发布出口、小号账号都在弹窗里改。
   读写真源：引擎数据\.dsh\场景记忆\生活\内容源.json 与 发布.json；
   账号只显示 mid 与同步时间（cookie 不回显）。
   ══════════════════════════════════════════════════════════════════ */
window.openLifeConfig = function () {
  const API = window.app && window.app.lifeConfig;
  if (!API || typeof API.get !== 'function') {
    try { if (window.__tbsToast) window.__tbsToast('生活配置没接上：主进程/preload 还是旧的，重启一次工作台。', true, 8000); } catch (e) { wbWarn(e) }
    return Promise.resolve(null);
  }
  const toast = (m, bad, ms) => { try { if (window.__tbsToast) window.__tbsToast(m, bad, ms); } catch (e) { wbWarn(e) } };
  let disposed = false;
  let d = null;
  let rows = [];

  // 1. 外壳：遮罩 + 对话框（点遮罩 / X / Esc 关闭）
  const mask = el('div', 'psed-mask');
  const dlg = el('div', 'psed-dlg cfg-dlg cfg-dlg-lg');
  const head = el('div', 'cfg-head');
  const hw = el('div', 'cfg-hw');
  hw.appendChild(el('div', 'cfg-title', '生活设置'));
  hw.appendChild(el('div', 'cfg-sub', '她刷什么、往外发什么、你的小号 —— 改完点保存，不用碰 JSON。'));
  const x = el('button', 'cfg-x', '✕');
  x.title = '关闭（Esc）';
  head.appendChild(hw); head.appendChild(x);
  dlg.appendChild(head);
  const body = el('div', 'cfg-body');
  dlg.appendChild(body);

  const wrap = el('div', 'life-wrap');
  body.appendChild(wrap);

  const accBar = el('div', 'life-acc');
  const accTxt = el('div', 'life-acc-t', '账号：读取中…');
  const bSync = el('button', 'cfg-btn', '同步账号');
  bSync.type = 'button';
  accBar.appendChild(accTxt);
  wrap.appendChild(accBar);

  const form = el('div', 'life-form');
  wrap.appendChild(form);

  function labeled(label, node, hint) {
    const f = el('div', 'life-f');
    f.appendChild(el('div', 'life-l', label));
    if (node.type !== 'checkbox') node.classList.add('life-in');
    f.appendChild(node);
    if (hint) f.appendChild(el('div', 'life-h', hint));
    return f;
  }

  // 2. 内容源
  const secContent = el('section', 'life-sec');
  secContent.appendChild(el('div', 'life-sec-h', '内容源 · 她刷什么'));
  const g1 = el('div', 'life-grid');
  secContent.appendChild(g1);
  const cEnabled = el('input'); cEnabled.type = 'checkbox'; cEnabled.checked = true;
  const cDaily = el('input'); cDaily.type = 'number'; cDaily.min = '1'; cDaily.max = '2'; cDaily.value = '2';
  const cDeep = el('input'); cDeep.type = 'number'; cDeep.min = '0'; cDeep.max = '3'; cDeep.value = '1';
  const cLike = el('input'); cLike.type = 'text'; cLike.placeholder = '明日方舟, 猫咪, Live2D';
  const cBlock = el('input'); cBlock.type = 'text'; cBlock.placeholder = '营销号, 标题党';
  g1.appendChild(labeled('总开关', cEnabled, '关掉 = 她不自己刷'));
  g1.appendChild(labeled('每天最多几次', cDaily, '1–2 次'));
  g1.appendChild(labeled('深读几条', cDeep, '她选定后才会读：简介/热评/弹幕/字幕'));
  g1.appendChild(labeled('爱看（逗号分隔）', cLike, '只做标记，清单仍全部给她，由她挑'));
  g1.appendChild(labeled('不想看（逗号分隔）', cBlock, '只做标记，不再替她过滤；她自己决定跳不跳'));

  secContent.appendChild(el('div', 'life-sec-sub', '源（bilibili 类型填 popular / ranking；rss / web 填 URL）'));
  const srcList = el('div', 'life-srcs');
  secContent.appendChild(srcList);
  const bAdd = el('button', 'life-btn', '+ 加一个源');
  bAdd.type = 'button';
  secContent.appendChild(bAdd);
  form.appendChild(secContent);

  function makeRow(s) {
    const r = el('div', 'life-src');
    const en = el('input'); en.type = 'checkbox'; en.checked = s.enabled !== false;
    en.title = '启用';
    const name = el('input', 'life-si'); name.type = 'text'; name.value = s.name || s.id || ''; name.placeholder = '名字';
    const plat = el('select', 'life-si');
    ['bilibili', 'rss', 'web'].forEach((p) => {
      const o = el('option'); o.value = p; o.textContent = p;
      if (String(s.platform || 'bilibili') === p) o.selected = true;
      plat.appendChild(o);
    });
    const ref = el('input', 'life-si life-sref'); ref.type = 'text';
    ref.value = String(s.platform || 'bilibili') === 'bilibili' ? String(s.kind || 'popular') : String(s.url || '');
    ref.placeholder = String(s.platform || 'bilibili') === 'bilibili' ? 'popular / ranking' : 'URL';
    const weight = el('input', 'life-si life-snum'); weight.type = 'number'; weight.min = '0'; weight.max = '10'; weight.value = String(s.weight || 1);
    weight.title = '权重（越大越优先）';
    const limit = el('input', 'life-si life-snum'); limit.type = 'number'; limit.min = '1'; limit.max = '30'; limit.value = String(s.limit || 10);
    limit.title = '每次最多几条候选';
    const del = el('button', 'life-del', '×');
    del.type = 'button';
    del.title = '删掉这个源（保存后生效）';
    del.addEventListener('click', () => {
      rows = rows.filter((y) => y.el !== r);
      r.remove();
    });
    plat.addEventListener('change', () => {
      ref.value = plat.value === 'bilibili' ? 'popular' : '';
      ref.placeholder = plat.value === 'bilibili' ? 'popular / ranking' : 'URL';
    });
    r.appendChild(en); r.appendChild(name); r.appendChild(plat); r.appendChild(ref);
    r.appendChild(weight); r.appendChild(limit); r.appendChild(del);
    srcList.appendChild(r);
    return { el: r, en, name, plat, ref, weight, limit };
  }

  bAdd.addEventListener('click', () => {
    rows.push(makeRow({ id: 'src-' + Date.now(), name: '新源', platform: 'rss', url: '', weight: 1, limit: 8, enabled: true }));
  });

  // 3. 说话
  const secPub = el('section', 'life-sec');
  secPub.appendChild(el('div', 'life-sec-h', '说话 · 她往外发什么'));
  const g2 = el('div', 'life-grid');
  const pOwner = el('input'); pOwner.type = 'text'; pOwner.placeholder = '你的 B站 UID（私信只发这个号）';
  const pComment = el('input'); pComment.type = 'checkbox'; pComment.checked = true;
  const pDm = el('input'); pDm.type = 'checkbox'; pDm.checked = true;
  const pDyn = el('input'); pDyn.type = 'checkbox'; pDyn.checked = true;
  const pReply = el('input'); pReply.type = 'checkbox'; pReply.checked = true;
  const pDmReply = el('input'); pDmReply.type = 'checkbox'; pDmReply.checked = true;
  g2.appendChild(labeled('主人 B站 UID', pOwner, '私信只发这个号；评论 @ 也用它'));
  g2.appendChild(labeled('开评论', pComment));
  g2.appendChild(labeled('开私信', pDm));
  g2.appendChild(labeled('开动态', pDyn));
  g2.appendChild(labeled('自动回评', pReply, '有人在评论区 @ 小号：收进来并回一句（额度 / 出口审批照旧；关掉只收不回）'));
  g2.appendChild(labeled('自动回私信', pDmReply, '有人给小号发私信：主人和名单内的人回一句，官方号与陌生人只收不回（关掉全都不回）'));
  secPub.appendChild(g2);
  form.appendChild(secPub);

  const bSave = el('button', 'cfg-btn is-primary', '保存配置');
  bSave.type = 'button';
  const note = el('div', 'cfg-fh', '改完点保存。账号不用填：在左边网页登录小号后点「同步账号」。');

  wrap.appendChild(el('div', 'life-foot', '改完点保存。账号不用填：在左边网页登录小号，点「同步账号」，壳会把 cookie 存到本机（不回显）。对外发消息带额度：写 12/时 · 30/天 · 间隔 120 秒 · 同视频 7 天一次。'));

  function splitWords(v) {
    return String(v || '').split(/[,，、\s]+/).map((y) => y.trim()).filter(Boolean);
  }

  function fill(cfgData) {
    d = cfgData || {};
    const c = d.content || {};
    const pub = d.publish || {};
    cEnabled.checked = c.enabled !== false;
    cDaily.value = String(c.dailyMax || 2);
    cDeep.value = String(c.deepRead || 0);
    cLike.value = ((c.taste && c.taste.like) || []).join(', ');
    cBlock.value = ((c.taste && c.taste.block) || []).join(', ');
    srcList.innerHTML = '';
    rows = [];
    ((c.sources || [])).forEach((s) => rows.push(makeRow(s)));
    pOwner.value = String(pub.ownerMid || '');
    pComment.checked = pub.commentEnabled !== false;
    pDm.checked = pub.dmEnabled !== false;
    pDyn.checked = pub.dynamicEnabled !== false;
    pReply.checked = pub.replyEnabled !== false;
    pDmReply.checked = pub.dmReplyEnabled !== false;
    paintAcc();
  }

  function paintAcc() {
    const a = d && d.account;
    if (!a || !a.hasSessdata) {
      accTxt.textContent = '账号：还没登录小号 —— 在左边网页登录后点「同步账号」';
      return;
    }
    const when = a.at ? new Date(a.at).toLocaleString() : '未知时间';
    accTxt.textContent = '账号：小号 mid ' + (a.mid || '?') + ' · 同步于 ' + when;
  }

  async function load() {
    try {
      const res = await API.get();
      if (disposed) return;
      fill(res);
      note.textContent = '已读取';
    } catch (e) {
      toast('读配置失败：' + ((e && e.message) || e), true, 8000);
    }
  }

  async function save() {
    try {
      const content = {
        enabled: cEnabled.checked,
        dailyMax: Math.max(1, Math.min(2, Number(cDaily.value) || 2)),
        deepRead: Math.max(0, Math.min(3, Number(cDeep.value) || 0)),
        taste: { like: splitWords(cLike.value), block: splitWords(cBlock.value) },
        sources: rows.map((y, i) => {
          const platform = y.plat.value;
          const base = {
            id: (y.name.value || '').trim().replace(/\s+/g, '-') || ('src-' + i),
            name: (y.name.value || '').trim() || '未命名',
            platform,
            weight: Math.max(0, Math.min(10, Number(y.weight.value) || 1)),
            limit: Math.max(1, Math.min(30, Number(y.limit.value) || 10)),
            enabled: y.en.checked
          };
          if (platform === 'bilibili') base.kind = (y.ref.value || 'popular').trim() || 'popular';
          else base.url = (y.ref.value || '').trim();
          return base;
        })
      };
      const publish = {
        ownerMid: (pOwner.value || '').trim(),
        commentEnabled: pComment.checked,
        dmEnabled: pDm.checked,
        dynamicEnabled: pDyn.checked,
        replyEnabled: pReply.checked,
        dmReplyEnabled: pDmReply.checked
      };
      const r = await API.save({ content, publish });
      if (!r || !r.ok) throw new Error((r && r.error) || '保存失败');
      note.textContent = '已保存 ' + new Date().toLocaleTimeString();
      toast('生活配置已保存', false, 4000);
    } catch (e) {
      toast('保存失败：' + ((e && e.message) || e), true, 8000);
    }
  }

  bSync.addEventListener('click', async () => {
    try {
      await API.syncAccount();
      toast('已请求同步（几秒后刷新看 mid）', false, 4000);
      setTimeout(load, 3000);
    } catch (e) { toast('同步失败：' + ((e && e.message) || e), true, 8000); }
  });
  bSave.addEventListener('click', save);

  // 4. 固定底栏：同步与保存永远可见（表单滚到底也不会丢）
  const foot = el('div', 'cfg-foot');
  foot.appendChild(note);
  foot.appendChild(bSync);
  foot.appendChild(bSave);
  dlg.appendChild(foot);

  // 5. 关闭与挂载
  function close() {
    disposed = true;
    try { mask.remove(); } catch (e) { wbWarn(e) }
    document.removeEventListener('keydown', onKey);
  }
  function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }
  x.addEventListener('click', close);
  mask.addEventListener('mousedown', (e) => { if (e.target === mask) close(); });
  document.addEventListener('keydown', onKey);
  mask.appendChild(dlg);
  document.body.appendChild(mask);
  load();
  return Promise.resolve(null);
};

/* ══════════════════════════════════════════════════════════════════
   生活 · 生活节奏（弹窗，2026-11-25）
   入口：生活场景工具条「节奏」按钮 + 面板设置项 lifeRhythm。
   三个"什么时候"摆到面板：
     刷   清醒时段 / 劲儿门槛 / 每小时恢复 / 刷一次扣多少
     评论 总开关 / 每小时 / 每天 / 间隔 / 同视频几天一次
     喊你 刷到喜欢的要不要通知 / 每天最多几次 / 走哪条通道
   真源 场景记忆\生活\节奏.json；消费方 工具\refresh-content.mjs、工具\bilibili-ops.mjs。
   每天刷几次 / 深读几条 仍在「生活设置」的内容源里，这里不重复放（避免两处改同一个数）。
   ══════════════════════════════════════════════════════════════════ */
window.openLifeRhythm = function () {
  const API = window.app && window.app.lifeConfig;
  if (!API || typeof API.get !== 'function') {
    try { if (window.__tbsToast) window.__tbsToast('生活节奏没接上：主进程/preload 还是旧的，重启一次工作台。', true, 8000); } catch (e) { wbWarn(e) }
    return Promise.resolve(null);
  }
  const toast = (m, bad, ms) => { try { if (window.__tbsToast) window.__tbsToast(m, bad, ms); } catch (e) { wbWarn(e) } };
  let disposed = false;
  let d = null;

  // 1. 外壳
  const mask = el('div', 'psed-mask');
  const dlg = el('div', 'psed-dlg cfg-dlg cfg-dlg-lg');
  const head = el('div', 'cfg-head');
  const hw = el('div', 'cfg-hw');
  hw.appendChild(el('div', 'cfg-title', '生活节奏'));
  hw.appendChild(el('div', 'cfg-sub', '三个「什么时候」：什么时候刷、什么时候能评论、刷到喜欢的什么时候喊你。改完点保存，不用碰 JSON。'));
  const x = el('button', 'cfg-x', '✕');
  x.title = '关闭（Esc）';
  head.appendChild(hw); head.appendChild(x);
  dlg.appendChild(head);
  const body = el('div', 'cfg-body');
  dlg.appendChild(body);
  const wrap = el('div', 'life-wrap');
  body.appendChild(wrap);
  const form = el('div', 'life-form');
  wrap.appendChild(form);

  function labeled(label, node, hint) {
    const f = el('div', 'life-f');
    f.appendChild(el('div', 'life-l', label));
    if (node.type !== 'checkbox') node.classList.add('life-in');
    f.appendChild(node);
    if (hint) f.appendChild(el('div', 'life-h', hint));
    return f;
  }
  function numInput(v, min, max, step) {
    const n = el('input');
    n.type = 'number'; n.min = String(min); n.max = String(max); n.step = String(step || 1);
    n.value = String(v);
    return n;
  }
  function clampNum(v, lo, hi, d) {
    const n = Number(v);
    if (!Number.isFinite(n)) return d;
    return Math.max(lo, Math.min(hi, n));
  }
  function toMin(v) {
    const m = String(v || '').match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return -1;
    const h = Number(m[1]); const mi = Number(m[2]);
    if (h < 0 || h > 23 || mi < 0 || mi > 59) return -1;
    return h * 60 + mi;
  }

  // 2. 什么时候刷
  const secB = el('section', 'life-sec');
  secB.appendChild(el('div', 'life-sec-h', '刷 · 什么时候刷'));
  const gB = el('div', 'life-grid');
  secB.appendChild(gB);
  const bFrom = el('input'); bFrom.type = 'time'; bFrom.value = '09:00';
  const bTo = el('input'); bTo.type = 'time'; bTo.value = '23:30';
  const bMin = numInput(25, 1, 100, 1);
  const bGrow = numInput(6, 0, 50, 1);
  const bCost = numInput(25, 0, 100, 1);
  gB.appendChild(labeled('清醒从', bFrom, '这个点之前她在睡，不刷'));
  gB.appendChild(labeled('清醒到', bTo, '过了这个点也不刷'));
  gB.appendChild(labeled('劲儿门槛', bMin, '0–100；不到这个值就不刷，等它攒上来'));
  gB.appendChild(labeled('每小时恢复', bGrow, '劲儿每小时自然涨多少'));
  gB.appendChild(labeled('刷一次扣', bCost, '真刷成一次才扣；跳过和失败不扣'));
  secB.appendChild(el('div', 'life-sec-sub', '每天最多几次 / 深读几条 不在这里 —— 去「生活设置 → 内容源」改（同一份 内容源.json，避免两个地方改同一个数）'));
  form.appendChild(secB);

  // 3. 什么时候能评论
  const secC = el('section', 'life-sec');
  secC.appendChild(el('div', 'life-sec-h', '评论 · 什么时候能评论'));
  const gC = el('div', 'life-grid');
  secC.appendChild(gC);
  const cOn = el('input'); cOn.type = 'checkbox'; cOn.checked = true;
  const cHour = numInput(12, 1, 60, 1);
  const cDay = numInput(30, 1, 300, 1);
  const cGap = numInput(120, 0, 3600, 1);
  const cVg = numInput(7, 0, 365, 1);
  gC.appendChild(labeled('允许评论', cOn, '关掉 = 一条都不发（脚本里直接拦）'));
  gC.appendChild(labeled('每小时最多', cHour, '不管对谁，一小时内总共几条'));
  gC.appendChild(labeled('每天最多', cDay, '跨小时的总上限'));
  gC.appendChild(labeled('两条之间至少（秒）', cGap, '防手滑连发'));
  gC.appendChild(labeled('同一视频隔几天', cVg, '同一条视频几天内只评论一次'));
  secC.appendChild(el('div', 'life-sec-sub', '还有一道独立的口子在「生活设置 → 说话 → 开评论」（发布.json），两个都开才发得出去；评论里 @ 谁由「主人 B站 UID」决定'));
  form.appendChild(secC);

  // 4. 什么时候喊你
  const secH = el('section', 'life-sec');
  secH.appendChild(el('div', 'life-sec-h', '喊你 · 刷到喜欢的要不要通知'));
  const gH = el('div', 'life-grid');
  secH.appendChild(gH);
  const hOn = el('input'); hOn.type = 'checkbox'; hOn.checked = true;
  const hPer = numInput(2, 0, 10, 1);
  const hChan = el('select');
  [['auto', '跟着通道顺序（微信→QQ→飞书）'], ['微信', '只走微信'], ['QQ', '只走 QQ'], ['飞书', '只走飞书']].forEach(([v, t]) => {
    const o = el('option'); o.value = v; o.textContent = t;
    hChan.appendChild(o);
  });
  gH.appendChild(labeled('刷到喜欢的喊我', hOn, '候选里有她平时爱看的词，就按通道顺序发你手机一条'));
  gH.appendChild(labeled('每天最多喊几次', hPer, '0 = 不喊；喊过的不重复喊'));
  gH.appendChild(labeled('走哪条通道', hChan, '通道能不能通在「社交 → 主动出消息」里测'));
  secH.appendChild(el('div', 'life-sec-sub', '喊的时机：她真刷完一条之后才喊，不提前；素材还是她挑，这里只是通知，不替她决定看什么'));
  form.appendChild(secH);

  // 5. 读取 / 保存
  function fill(res) {
    d = res || {};
    const r = (d && d.rhythm) || {};
    const b = r.browse || {};
    const c = r.comment || {};
    const h = r.hail || {};
    bFrom.value = String(b.from || '09:00');
    bTo.value = String(b.to || '23:30');
    bMin.value = String(b.minEnergy != null ? b.minEnergy : 25);
    bGrow.value = String(b.growPerHour != null ? b.growPerHour : 6);
    bCost.value = String(b.cost != null ? b.cost : 25);
    cOn.checked = c.enabled !== false;
    cHour.value = String(c.hourMax != null ? c.hourMax : 12);
    cDay.value = String(c.dayMax != null ? c.dayMax : 30);
    cGap.value = String(c.cooldownSec != null ? c.cooldownSec : 120);
    cVg.value = String(c.videoCooldownDays != null ? c.videoCooldownDays : 7);
    hOn.checked = h.enabled !== false;
    hPer.value = String(h.perDay != null ? h.perDay : 2);
    hChan.value = String(h.channel || 'auto');
  }
  async function load() {
    try {
      const res = await API.get();
      if (disposed) return;
      fill(res);
      note.textContent = '已读取';
    } catch (e) {
      toast('读节奏失败：' + ((e && e.message) || e), true, 8000);
    }
  }
  async function save() {
    const from = toMin(bFrom.value);
    const to = toMin(bTo.value);
    if (from < 0 || to < 0) { toast('时段填成 HH:MM，比如 09:00 / 23:30', true, 8000); return; }
    if (to <= from) { toast('「清醒到」必须晚于「清醒从」（暂不支持跨天）', true, 8000); return; }
    const rhythm = {
      browse: {
        from: bFrom.value, to: bTo.value,
        minEnergy: Math.round(clampNum(bMin.value, 1, 100, 25)),
        growPerHour: Math.round(clampNum(bGrow.value, 0, 50, 6)),
        cost: Math.round(clampNum(bCost.value, 0, 100, 25))
      },
      comment: {
        enabled: cOn.checked,
        hourMax: Math.round(clampNum(cHour.value, 1, 60, 12)),
        dayMax: Math.round(clampNum(cDay.value, 1, 300, 30)),
        cooldownSec: Math.round(clampNum(cGap.value, 0, 3600, 120)),
        videoCooldownDays: Math.round(clampNum(cVg.value, 0, 365, 7))
      },
      hail: {
        enabled: hOn.checked,
        perDay: Math.round(clampNum(hPer.value, 0, 10, 2)),
        channel: hChan.value || 'auto'
      }
    };
    try {
      const r = await API.save({ rhythm });
      if (!r || !r.ok) throw new Error((r && r.error) || '保存失败');
      note.textContent = '已保存 ' + new Date().toLocaleTimeString();
      toast('生活节奏已保存（下一轮刷内容就按新规矩来）', false, 5000);
    } catch (e) {
      toast('保存失败：' + ((e && e.message) || e), true, 8000);
    }
  }

  const note = el('div', 'cfg-fh', '只改节奏，不动内容源；保存后脚本下一轮读新值。');
  const bSave = el('button', 'cfg-btn is-primary', '保存节奏');
  bSave.type = 'button';
  bSave.addEventListener('click', save);
  wrap.appendChild(el('div', 'life-foot', '这三个"什么时候"写在同一份 节奏.json：refresh-content.mjs 读它判时段与劲儿，bilibili-ops.mjs 读它判额度，刷完一条按它决定喊不喊你。'));
  const foot = el('div', 'cfg-foot');
  foot.appendChild(note);
  foot.appendChild(bSave);
  dlg.appendChild(foot);

  // 6. 关闭与挂载
  function close() {
    disposed = true;
    try { mask.remove(); } catch (e) { wbWarn(e) }
    document.removeEventListener('keydown', onKey);
  }
  function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }
  x.addEventListener('click', close);
  mask.addEventListener('mousedown', (e) => { if (e.target === mask) close(); });
  document.addEventListener('keydown', onKey);
  mask.appendChild(dlg);
  document.body.appendChild(mask);
  load();
  return Promise.resolve(null);
};

/* ══════════════════════════════════════════════════════════════════
   社交 · 主动出消息走哪个通道（弹窗，2026-11-25）
   入口：社交场景「通道规矩」卡（type=links，open=openChannelOrder），不常驻面板。
   默认 微信 → QQ → 飞书 → 其它，前一条不通顺位往下。
   真源 外壳\data\通道优先级.json；探测口径在 工具\channel-send.mjs。
   ══════════════════════════════════════════════════════════════════ */
window.openChannelOrder = function () {
  const api = window.app && window.app.channelPriority;
  if (!api || typeof api.get !== 'function') {
    try { if (window.__tbsToast) window.__tbsToast('通道优先级没接上：主进程/preload 还是旧的，重启一次工作台。', true, 8000); } catch (e) { wbWarn(e) }
    return Promise.resolve(null);
  }
  function mk(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function toast(msg, bad, ms) { try { if (window.__tbsToast) window.__tbsToast(msg, !!bad, ms || (bad ? 8000 : 4000)); } catch (e) { wbWarn(e) } }

  const LABEL = { wechat: '微信', qq: 'QQ', feishu: '飞书', other: '其它' };
  const DESC = { wechat: '鲸鲸内核 + 微信客户端', qq: 'OneBot 小号', feishu: 'dsh-im 插件', other: 'B站私信' };
  let order = [];
  let probed = null;

  // 1. 外壳：遮罩 + 对话框（点遮罩 / X / Esc 关闭）
  const mask = mk('div', 'psed-mask');
  const dlg = mk('div', 'psed-dlg cfg-dlg');
  const head = mk('div', 'cfg-head');
  const hw = mk('div', 'cfg-hw');
  hw.appendChild(mk('div', 'cfg-title', '主动出消息走哪个通道'));
  hw.appendChild(mk('div', 'cfg-sub', '她主动找你时按这个顺序试：前一条不通就顺位往下。改完点保存即生效，不用碰 JSON。'));
  const x = mk('button', 'cfg-x', '✕');
  x.title = '关闭（Esc）';
  head.appendChild(hw); head.appendChild(x);
  dlg.appendChild(head);
  const body = mk('div', 'cfg-body');
  dlg.appendChild(body);

  const bar = mk('div', 'chp-bar');
  bar.appendChild(mk('div', 'chp-title', '顺序'));
  const cEnabled = mk('input'); cEnabled.type = 'checkbox'; cEnabled.checked = true;
  const lEn = mk('label', 'chp-lab');
  lEn.appendChild(cEnabled);
  lEn.appendChild(document.createTextNode(' 开着'));
  bar.appendChild(lEn);
  bar.appendChild(mk('div', 'chp-sp'));
  bar.appendChild(mk('div', 'chp-hint', '不通的那条自动跳过，不会硬发'));
  body.appendChild(bar);

  const list = mk('div', 'chp-list');
  body.appendChild(list);
  const last = mk('div', 'chp-last', '');
  body.appendChild(last);

  const bProbe = mk('button', 'cfg-btn', '探测一次'); bProbe.type = 'button';
  const bSave = mk('button', 'cfg-btn is-primary', '保存'); bSave.type = 'button';
  const foot = mk('div', 'cfg-foot');
  foot.appendChild(mk('div', 'cfg-fh', '顺序改完点保存即生效；「探测一次」检查此刻哪条真能通。'));
  foot.appendChild(bProbe);
  foot.appendChild(bSave);
  dlg.appendChild(foot);

  function paint() {
    list.innerHTML = '';
    order.forEach(function (k, i) {
      const row = mk('div', 'chp-row');
      const p = probed ? (probed.find(function (y) { return y.key === k; }) || null) : null;
      row.appendChild(mk('div', 'chp-n', String(i + 1)));
      row.appendChild(mk('div', 'chp-name', LABEL[k] || k));
      row.appendChild(mk('div', 'chp-desc', DESC[k] || ''));
      const st = mk('div', 'chp-st' + (p ? (p.ok ? ' ok' : ' off') : ''), p ? (p.ok ? '通' : '不通') : '未探测');
      if (p && !p.ok && p.why) st.title = p.why;
      row.appendChild(st);
      const up = mk('button', 'chp-mv', '↑'); up.type = 'button';
      const dn = mk('button', 'chp-mv', '↓'); dn.type = 'button';
      up.disabled = (i === 0);
      dn.disabled = (i === order.length - 1);
      up.addEventListener('click', function () {
        if (i === 0) return;
        order = order.slice();
        const y = order.splice(i, 1)[0];
        order.splice(i - 1, 0, y);
        paint();
      });
      dn.addEventListener('click', function () {
        if (i >= order.length - 1) return;
        order = order.slice();
        const y = order.splice(i, 1)[0];
        order.splice(i + 1, 0, y);
        paint();
      });
      row.appendChild(up); row.appendChild(dn);
      if (p && !p.ok && p.why) row.appendChild(mk('div', 'chp-why', p.why));
      list.appendChild(row);
    });
  }

  function paintLast(r) {
    const l = r && r.last;
    if (!l) { last.textContent = '还没发过。'; return; }
    last.textContent = '最近一次：' + l.at + ' · ' + (l.ok ? '✓ ' + (l.label || '') + ' ' + (l.detail || '') : '✗ ' + (l.error || ''));
  }

  async function load() {
    try {
      const r = await api.get();
      const c = (r && r.config) || {};
      order = (c.order || ['wechat', 'qq', 'feishu', 'other']).slice();
      cEnabled.checked = c.enabled !== false;
      paint();
      paintLast(r);
    } catch (e) { toast('读通道优先级失败：' + ((e && e.message) || e), true); }
  }

  async function save() {
    bSave.disabled = true;
    try {
      const r = await api.save({ order: order, enabled: cEnabled.checked });
      if (!r || !r.ok) throw new Error((r && r.error) || '保存失败');
      toast('通道顺序已保存', false);
      await load();
    } catch (e) { toast('保存失败：' + ((e && e.message) || e), true); }
    finally { bSave.disabled = false; }
  }

  async function probe() {
    bProbe.disabled = true;
    try {
      const r = await api.probe();
      if (!r || !r.ok) throw new Error((r && r.error) || '探测失败');
      probed = (r.channels || []).map(function (y) { return { key: y.key, ok: y.ok, why: y.why, label: y.label }; });
      paint();
      const first = probed.find(function (y) { return y.ok; });
      toast('探测完成：' + (first ? '现在会走 ' + (first.label || first.key) : '没有能通的通道'), !first, first ? 5000 : 8000);
    } catch (e) { toast('探测失败：' + ((e && e.message) || e), true); }
    finally { bProbe.disabled = false; }
  }

  function close() {
    try { mask.remove(); } catch (e) { wbWarn(e) }
    document.removeEventListener('keydown', onKey);
  }
  function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }
  x.addEventListener('click', close);
  mask.addEventListener('mousedown', function (e) { if (e.target === mask) close(); });
  document.addEventListener('keydown', onKey);
  bSave.addEventListener('click', save);
  bProbe.addEventListener('click', probe);

  mask.appendChild(dlg);
  document.body.appendChild(mask);
  load();
  return Promise.resolve(null);
};/* ══════════════════════════════════════════════════════════════════
   场景设置（弹窗，2026-11-25）
   每个场景一张常驻「设置」卡 → 这里。先看目录，点一项进单项：
   能改的给表单，只读的给当前值，已有专用弹窗的（人格与表达 / 生活设置 / 主动出消息）直接开那个。
   数据来自 外壳\scene-config.js（主进程），渲染侧不读文件、不猜字段。
   ══════════════════════════════════════════════════════════════════ */
window.__cfgCall = function (name) {
  // 统一入口：'scene-cfg:<场景>[:<项>]' 走场景设置弹窗（带项就直达那一项）；
  // 'scene-abil:<场景>' 走场景能力弹窗（这场景现在有哪些功能）；其余按 window 函数名
  if (!name) return null;
  var m = String(name).match(/^scene-cfg:([a-z0-9-]+)(?::([A-Za-z0-9_-]+))?$/);
  if (m) return function () { return window.openSceneCfg(m[1], m[2] || ''); };
  var m2 = String(name).match(/^scene-abil:([a-z0-9-]+)$/);
  if (m2) return function () { return window.openSceneAbilities(m2[1]); };
  var fn = window[name] || (window.__cfgOpen && window.__cfgOpen[name]);
  return typeof fn === 'function' ? fn : null;
};

window.openSceneCfg = function (sceneId, key) {
  var api = window.app && window.app.sceneCfg;
  if (!api || typeof api.list !== 'function') {
    try { if (window.__tbsToast) window.__tbsToast('场景设置没接上：主进程/preload 还是旧的，重启一次工作台。', true, 8000); } catch (e) { wbWarn(e) }
    return Promise.resolve(null);
  }
  var NAME = { pet: '胡闹的大肥鱼', life: '生活', social: '社交', memory: '记忆', console: '控制台', 'code-dev': '程序开发', 'pc-cleanup': '本地电脑', 'self-review': '自我复盘' };
  var KIND = { open: '有专用面板', view: '只读', edit: '可改' };
  var sid = String(sceneId || '');
  var items = [];
  var armed = false;
  var curKey = '';
  var pendingKey = key ? String(key) : '';   // 工具栏按钮可以直达某一项，不用先进目录
  var directOpen = false;                    // 直达进来的：底部按钮是「关闭」而不是「返回目录」
  var dirty = false;                         // 这一屏有没有改过还没保存（2026-12-01）
  var closeArmed = false;                    // 有改动时点关闭，第一次只提示，第二次才丢
  var closeTimer = null;

  function mk(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function toast(msg, bad, ms) { try { if (window.__tbsToast) window.__tbsToast(msg, !!bad, ms || (bad ? 8000 : 4000)); } catch (e) { wbWarn(e) } }

  // 1. 外壳：头（标题 + 一行说明）/ 体（滚动）/ 脚（固定）
  var mask = mk('div', 'psed-mask');
  var dlg = mk('div', 'psed-dlg cfg-dlg');
  var head = mk('div', 'cfg-head');
  var hw = mk('div', 'cfg-hw');
  var hT = mk('div', 'cfg-title', '');
  var hS = mk('div', 'cfg-sub', '');
  hw.appendChild(hT); hw.appendChild(hS);
  var x = mk('button', 'cfg-x', '✕'); x.type = 'button'; x.title = '关闭（Esc）';
  head.appendChild(hw); head.appendChild(x);
  dlg.appendChild(head);
  function setHead(title, sub) { hT.textContent = title || ''; hS.textContent = sub || ''; hS.style.display = sub ? '' : 'none'; }
  setHead((NAME[sid] || sid) + ' · 设置', '这个场景真有的设置：能改的都在这儿改，复杂的直接开它自己的面板。');
  var body = mk('div', 'cfg-body');
  dlg.appendChild(body);
  var foot = mk('div', 'cfg-foot');
  var bBack = mk('button', 'cfg-btn', '← 返回目录');
  var fh = mk('div', 'cfg-fh', '');
  var bSave = mk('button', 'cfg-btn is-primary', '保存');
  bBack.type = 'button'; bSave.type = 'button';
  bBack.style.display = 'none'; bSave.style.display = 'none';
  foot.appendChild(bBack); foot.appendChild(fh); foot.appendChild(bSave);
  dlg.appendChild(foot);

  // 2. 目录视图
  function renderList() {
    body.innerHTML = '';
    var tip = mk('div', 'sc-tip', '正在读这个场景的配置…');
    body.appendChild(tip);
    api.list(sid).then(function (r) {
      body.innerHTML = '';
      if (!r || !r.ok) {
        body.appendChild(mk('div', 'sc-empty', '读不到配置目录：' + ((r && r.error) || '主进程没回话')));
        return;
      }
      items = r.items || [];
      if (!items.length) {
        body.appendChild(mk('div', 'sc-empty', '这个场景还没有登记任何设置项。'));
        return;
      }
      // 工具栏按钮直达某一项：不进目录、不闪列表，直接读那一项（2026-11-25）
      if (pendingKey) {
        var want = items.find(function (x) { return x.key === pendingKey; });
        pendingKey = '';
        if (want) { directOpen = true; openItem(want, null); return; }
        toast('这个场景没有「' + String(key || '') + '」这项设置', true);
      }
      items.forEach(function (it) {
        var row = mk('div', 'sc-row');
        row.appendChild(mk('span', 'sc-dot' + (it.kind === 'edit' ? ' is-edit' : '')));
        var main = mk('div', 'sc-main');
        var tt = mk('div', 'sc-t');
        tt.appendChild(mk('span', 'sc-name', it.title || it.key));
        tt.appendChild(mk('span', 'sc-badge' + (it.kind === 'edit' ? ' is-edit' : ''), KIND[it.kind] || ''));
        main.appendChild(tt);
        if (it.desc) main.appendChild(mk('div', 'sc-d', it.desc));
        if (it.kind !== 'open' && it.ok === false) main.appendChild(mk('div', 'sc-d sc-sum-bad', it.summary || '读不到'));
        row.appendChild(main);
        var act = mk('button', 'cfg-btn', it.kind === 'edit' ? '改' : (it.kind === 'view' ? '看' : '打开'));
        act.type = 'button';
        act.addEventListener('click', function () { openItem(it, act); });
        row.appendChild(act);
        body.appendChild(row);
      });
    }).catch(function (e) { toast('读配置目录失败：' + String((e && e.message) || e), true); });
  }

  function openItem(it, btn) {
    if (it.kind === 'open') {
      var fn = it.open ? window[it.open] : null;
      if (typeof fn !== 'function') { toast('「' + (it.title || '') + '」的入口还没接上：重启一次工作台', true); return; }
      close(true);   // 切到它自己的面板，不是丢改动
      try { Promise.resolve(fn()); } catch (e) { wbWarn(e); toast('打开失败：' + String((e && e.message) || e), true); }
      return;
    }
    if (btn) btn.disabled = true;
    api.read(sid, it.key).then(function (d) {
      if (btn) btn.disabled = false;
      if (!d || !d.ok) { toast('读「' + (it.title || '') + '」失败：' + ((d && d.error) || '没回话'), true); return; }
      renderItem(d, it);
    }).catch(function (e) {
      if (btn) btn.disabled = false;
      toast('读失败：' + String((e && e.message) || e), true);
    });
  }

  // 3. 单项视图：分组表单 / 只读表（2026-11-25 重做排版：一块一组，字段两列，开关单占一行）
  function renderItem(d, it) {
    curKey = it.key;
    armed = false;
    dirty = false;
    closeArmed = false;
    body.innerHTML = '';
    bBack.style.display = '';
    bBack.textContent = directOpen ? '关闭' : '← 返回目录';
    fh.textContent = ''; fh.className = 'cfg-fh';
    setHead(d.title || it.title || '', d.desc || '');
    body._card = null;
    body._kind = d.kind;

    if (d.kind === 'view') {
      // 兼容旧只读项（表里已经没有了）：一行一个键值
      var secv = mk('div', 'sc-sec');
      (d.rows || []).forEach(function (row) {
        var line = mk('div', 'sc-kvrow');
        line.appendChild(mk('div', 'sc-kvk', row.label));
        line.appendChild(mk('div', 'sc-kvv', row.value == null ? '—' : String(row.value)));
        secv.appendChild(line);
      });
      body.appendChild(secv);
      if (d.missing) body.appendChild(mk('div', 'sc-fh', '这个文件还没生成：跑一次相关任务就有了。'));
      bSave.style.display = 'none';
    } else {
      if (d.danger) body.appendChild(mk('div', 'sc-warn', '这一项会立刻改变壳的行为：点保存后再点一次「确认保存」才生效。'));
      var fields = d.fields || [];
      var ctrls = {};
      // 按 group 分块：同组进一块；没写 group 的归一块且不显示标题
      var groups = [];
      fields.forEach(function (f) {
        var gname = f.group || '';
        var g = null;
        for (var i = 0; i < groups.length; i++) if (groups[i].name === gname) { g = groups[i]; break; }
        if (!g) { g = { name: gname, list: [] }; groups.push(g); }
        g.list.push(f);
      });
      groups.forEach(function (g) {
        var sec = mk('div', 'sc-sec');
        if (g.name) { sec.appendChild(mk('div', 'sc-sec-h', g.name)); }
        var grid = mk('div', 'sc-grid');
        g.list.forEach(function (f) {
          var ctl;
          if (f.t === 'bool') {
            // 开关：单占一行（标签在左、开关在右），说明压在下面
            var wrapB = mk('div', 'sc-field is-wide');
            var swrow = mk('label', 'sc-swrow');
            swrow.appendChild(mk('span', 'sc-swlab', f.label));
            ctl = mk('input', 'sc-sw'); ctl.type = 'checkbox'; ctl.checked = !!f.value;
            swrow.appendChild(ctl);
            wrapB.appendChild(swrow);
            if (f.hint) wrapB.appendChild(mk('div', 'sc-fh', f.hint));
            grid.appendChild(wrapB);
            ctrls[f.p] = { f: f, ctl: ctl };
            return;
          }
          // 下拉：选项就是代码真认的值（2026-12-01）。
          // 以前这类字段是自由文本，面板提示写的值代码不认，填进去被静默当默认值 —— 设置界面在骗人。
          if (f.t === 'select') {
            var wrapS = mk('div', 'sc-field' + (f.wide ? ' is-wide' : ''));
            wrapS.appendChild(mk('label', 'sc-fl', f.label));
            ctl = mk('select', 'sc-in');
            var opts = f.options || [];
            var cur = f.value == null ? '' : String(f.value);
            var known = false;
            opts.forEach(function (o) {
              var op = document.createElement('option');
              op.value = String(o.v);
              op.textContent = String(o.t || o.v);
              op.title = String(o.v);
              if (String(o.v) === cur) { op.selected = true; known = true; }
              ctl.appendChild(op);
            });
            // 文件里存着一个不认识的旧值：也别装作没看见，摆出来并标明保存会被拒
            if (!known && cur) {
              var badOp = document.createElement('option');
              badOp.value = cur;
              badOp.textContent = '未知值：' + cur + '（保存会被拒）';
              badOp.selected = true;
              ctl.appendChild(badOp);
            }
            wrapS.appendChild(ctl);
            if (f.hint) wrapS.appendChild(mk('div', 'sc-fh', f.hint));
            grid.appendChild(wrapS);
            ctrls[f.p] = { f: f, ctl: ctl };
            return;
          }
          var wrap = mk('div', 'sc-field' + (f.wide ? ' is-wide' : ''));
          wrap.appendChild(mk('label', 'sc-fl', f.label));
          ctl = mk('input', 'sc-in');
          ctl.type = f.t === 'num' ? 'number' : 'text';
          if (f.t === 'num') { if (f.min != null) ctl.min = String(f.min); if (f.max != null) ctl.max = String(f.max); if (f.step != null) ctl.step = String(f.step); }
          ctl.value = f.value == null ? '' : String(f.value);
          if (f.unset) ctl.placeholder = '还没配过 · 保存后写入';
          wrap.appendChild(ctl);
          if (f.hint) wrap.appendChild(mk('div', 'sc-fh', f.hint));
          grid.appendChild(wrap);
          ctrls[f.p] = { f: f, ctl: ctl };
        });
        sec.appendChild(grid);
        // 定时任务：每条任务末尾给一个删除入口（两次点击确认）。index 从字段路径 tasks.<n>. 反推，
        // 不靠任务名 —— 两条任务重名时按名字找会删错（2026-12-01）
        if (d.dyn === 'petTimers') {
          var mIdx = String((g.list[0] && g.list[0].p) || '').match(/^tasks\.(\d+)\./);
          if (mIdx) {
            var delIdx = Number(mIdx[1]);
            var delWrap = mk('div', 'sc-field is-wide');
            var bDel = mk('button', 'cfg-btn', '删掉这条任务');
            bDel.type = 'button';
            (function (idx, btn) {
              var armedDel = false;
              var timerDel = null;
              btn.addEventListener('click', function () {
                if (!armedDel) {
                  armedDel = true;
                  btn.textContent = '确认删掉第 ' + (idx + 1) + ' 条';
                  timerDel = setTimeout(function () { armedDel = false; btn.textContent = '删掉这条任务'; }, 4000);
                  return;
                }
                if (timerDel) clearTimeout(timerDel);
                btn.disabled = true;
                api.task('pet', 'timers', 'del', { index: idx }).then(function (r) {
                  if (!r || !r.ok) { btn.disabled = false; armedDel = false; btn.textContent = '删掉这条任务'; toast('删除失败：' + ((r && r.error) || '没回话'), true); return; }
                  toast('已删掉「' + (r.removed || '这条任务') + '」', false, 3000);
                  openItem(it, null);
                }).catch(function (e) {
                  btn.disabled = false; armedDel = false; btn.textContent = '删掉这条任务';
                  toast('删除失败：' + String((e && e.message) || e), true);
                });
              });
            })(delIdx, bDel);
            delWrap.appendChild(bDel);
            sec.appendChild(delWrap);
          }
        }
        body.appendChild(sec);
      });
      // 定时任务：以前只能改现有三条，想加一条得自己打开 pet\定时.json 手写（2026-12-01 补）
      if (d.dyn === 'petTimers') {
        var addSec = mk('div', 'sc-sec');
        addSec.appendChild(mk('div', 'sc-sec-h', '加一条新任务'));
        var addGrid = mk('div', 'sc-grid');
        var fTime = mk('div', 'sc-field');
        fTime.appendChild(mk('label', 'sc-fl', '时间'));
        var iTime = mk('input', 'sc-in');
        iTime.type = 'text'; iTime.placeholder = '09:30'; iTime.maxLength = 5;
        fTime.appendChild(iTime);
        fTime.appendChild(mk('div', 'sc-fh', 'HH:MM，24 小时制'));
        addGrid.appendChild(fTime);
        var fWhat = mk('div', 'sc-field is-wide');
        fWhat.appendChild(mk('label', 'sc-fl', '到点让它干什么'));
        var iWhat = mk('input', 'sc-in');
        iWhat.type = 'text'; iWhat.placeholder = '到点发给她的那句话';
        fWhat.appendChild(iWhat);
        addGrid.appendChild(fWhat);
        var addWrap = mk('div', 'sc-field is-wide');
        var bAdd = mk('button', 'cfg-btn is-primary', '加到表里');
        bAdd.type = 'button';
        addWrap.appendChild(bAdd);
        addGrid.appendChild(addWrap);
        addSec.appendChild(addGrid);
        body.appendChild(addSec);
        bAdd.addEventListener('click', function () {
          bAdd.disabled = true;
          api.task('pet', 'timers', 'add', { time: String(iTime.value || '').trim(), text: String(iWhat.value || '').trim() }).then(function (r) {
            bAdd.disabled = false;
            if (!r || !r.ok) { toast('没加成：' + ((r && r.error) || '没回话'), true); return; }
            toast('已加到表里（共 ' + r.count + ' 条）', false, 3000);
            openItem(it, null);
          }).catch(function (e) {
            bAdd.disabled = false;
            toast('没加成：' + String((e && e.message) || e), true);
          });
        });
      }
      // 记下打开时的值：点保存时先比一遍，没改动就不再写盘（以前打开就点保存也会白写一次 + 多一份 .bak）
      var orig = {};
      Object.keys(ctrls).forEach(function (k) {
        var c = ctrls[k];
        orig[k] = c.f.t === 'bool' ? !!c.ctl.checked : String(c.ctl.value);
        c.ctl.addEventListener('input', function () { dirty = true; });
        c.ctl.addEventListener('change', function () { dirty = true; });
      });
      body._card = { _ctrls: ctrls, _danger: !!d.danger, _orig: orig };
      bSave.style.display = '';
      bSave.textContent = '保存';
      bSave.disabled = false;
    }
    if (d.file) body.appendChild(mk('div', 'sc-file', '写入 ' + d.file));
  }

  function doSave() {
    var card = body._card;
    if (!card || body._kind !== 'edit' || !card._ctrls) return;
    var patch = {};
    var changed = false;
    Object.keys(card._ctrls).forEach(function (k) {
      var c = card._ctrls[k];
      // 非布尔一律原样交出去：空串要如实报「不能为空」，
      // 先 Number('') 会变成 0，主进程只能报「不能小于最小值」，用户看不出是空值（2026-12-01）
      if (c.f.t === 'bool') patch[k] = !!c.ctl.checked;
      else patch[k] = c.ctl.value;
      if (String(patch[k]) !== String(card._orig[k])) changed = true;
    });
    if (!changed) {
      // 改回原值也算没改动：把上一次的「确认保存」一起退回去，别让下一次点保存跳过确认
      if (armed) { armed = false; bSave.textContent = '保存'; fh.textContent = ''; fh.className = 'cfg-fh'; }
      toast('没有改动，不用保存', false, 2500); return;
    }
    if (card._danger && !armed) {
      armed = true;
      bSave.textContent = '确认保存';
      fh.textContent = '会立即生效，确认再点一次。';
      return;
    }
    bSave.disabled = true;
    fh.className = 'cfg-fh';
    fh.textContent = '正在写…';
    api.save(sid, curKey, patch).then(function (r) {
      bSave.disabled = false;
      if (!r || !r.ok) {
        fh.className = 'cfg-fh is-bad';
        fh.textContent = '没写成：' + ((r && r.error) || '主进程没回话');
        toast('保存失败', true); armed = false; bSave.textContent = '保存'; return;
      }
      toast('已保存', false, 3000);
      dirty = false;
      if (directOpen) { close(true); return; }
      showList();
    }).catch(function (e) {
      bSave.disabled = false;
      fh.className = 'cfg-fh is-bad';
      fh.textContent = '没写成：' + String((e && e.message) || e);
      toast('保存失败', true);
    });
  }

  function showList() {
    curKey = '';
    armed = false;
    dirty = false;
    bBack.style.display = 'none';
    bSave.style.display = 'none';
    fh.textContent = ''; fh.className = 'cfg-fh';
    setHead((NAME[sid] || sid) + ' · 设置', '这个场景真有的设置：能改的都在这儿改，复杂的直接开它自己的面板。');
    renderList();
  }

  // 4. 关闭：有没保存的改动时，第一次只提示，再点一次才丢（2026-12-01）
  function close(force) {
    if (!force && dirty && body._kind === 'edit') {
      if (!closeArmed) {
        closeArmed = true;
        toast('有改动还没保存：再点一次关闭就丢弃，点「保存」才留下', true, 6000);
        if (closeTimer) clearTimeout(closeTimer);
        closeTimer = setTimeout(function () { closeArmed = false; }, 6000);
        return;
      }
    }
    if (closeTimer) clearTimeout(closeTimer);
    try { mask.remove(); } catch (e) { wbWarn(e) }
    document.removeEventListener('keydown', onKey);
  }
  function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }
  // ⛔ 不能直接传 close：click 事件会被当成 force 参数，等于永远强关
  x.addEventListener('click', function () { close(); });
  mask.addEventListener('mousedown', function (e) { if (e.target === mask) close(); });
  document.addEventListener('keydown', onKey);
  bBack.addEventListener('click', function () { if (directOpen) { close(); return; } showList(); });
  bSave.addEventListener('click', doSave);

  mask.appendChild(dlg);
  document.body.appendChild(mask);
  showList();
  return Promise.resolve(null);
};

/* ══════════════════════════════════════════════════════════════════
   场景能力（弹窗，2026-11-25）
   为什么有它：场景不是"把活推来推去"的隔断，是能力容器。这个弹窗一次回答两件事——
     ① 这个场景能接什么任务（关键词，跟派发路由同一套口径）
     ② 它现在有哪些功能（面板 / 工具条按钮 / 常用命令），每条都能当场点开
   数据来自 外壳\scene-capability.js（主进程现算），与 工具\scene-capability.mjs 查 是同一份算法。
   ══════════════════════════════════════════════════════════════════ */
window.openSceneAbilities = function (sceneId) {
  var api = window.app && window.app.sceneAbil;
  if (!api || typeof api.list !== 'function') {
    try { if (window.__tbsToast) window.__tbsToast('场景能力没接上：主进程/preload 还是旧的，重启一次工作台。', true, 8000); } catch (e) { wbWarn(e) }
    return Promise.resolve(null);
  }
  function mk(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function toast(msg, bad, ms) { try { if (window.__tbsToast) window.__tbsToast(msg, !!bad, ms || (bad ? 8000 : 4000)); } catch (e) { wbWarn(e) } }

  // 1. 骨架（与设置弹窗同一套 cfg-*，不另造样式）
  var mask = mk('div', 'psed-mask');
  var dlg = mk('div', 'psed-dlg cfg-dlg ab-dlg');
  var head = mk('div', 'cfg-head');
  var hw = mk('div', 'cfg-hw');
  var hT = mk('div', 'cfg-title', '读取能力…');
  var hS = mk('div', 'cfg-sub', '');
  hw.appendChild(hT); hw.appendChild(hS);
  var x = mk('button', 'cfg-x', '✕'); x.type = 'button'; x.title = '关闭（Esc）';
  head.appendChild(hw); head.appendChild(x);
  dlg.appendChild(head);
  var body = mk('div', 'cfg-body');
  dlg.appendChild(body);
  var foot = mk('div', 'cfg-foot');
  foot.appendChild(mk('div', 'cfg-fh', '这些就是它现在能做的事：面板点开看一眼，按钮点开就是对应弹窗，命令可直接复制。'));
  var bClose = mk('button', 'cfg-btn is-primary', '关闭'); bClose.type = 'button';
  foot.appendChild(bClose);
  dlg.appendChild(foot);

  function close() { try { mask.remove(); } catch (e) { wbWarn(e) } document.removeEventListener('keydown', onKey); }
  function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }
  x.addEventListener('click', close);
  bClose.addEventListener('click', close);
  mask.addEventListener('mousedown', function (e) { if (e.target === mask) close(); });
  document.addEventListener('keydown', onKey);

  // 2. 打开某一项：面板切过去（__kunOpenPanel）／按钮按 open 名字解析（scene-cfg:… 就是设置弹窗）
  function run(action) {
    if (!action) return;
    if (action.t === 'panel') {
      if (!action.id) return;
      close();
      if (window.__kunOpenPanel && window.__kunOpenPanel(action.id)) return;
      toast('这个面板在当前场合没开：' + action.id, true);
      return;
    }
    if (action.t === 'call') {
      var fn = window.__cfgCall ? window.__cfgCall(action.name) : null;
      if (typeof fn !== 'function') { toast('这一项还没有入口：' + action.name, true); return; }
      close();
      try { Promise.resolve(fn()); } catch (e) { wbWarn(e); toast('打开失败：' + String((e && e.message) || e), true); }
    }
  }

  mask.appendChild(dlg);
  document.body.appendChild(mask);

  api.list(String(sceneId || '')).then(function (r) {
    if (!r || !r.ok) {
      hT.textContent = '场景能力';
      body.appendChild(mk('div', 'sc-empty', '读不到：' + ((r && r.error) || '主进程没回话')));
      return;
    }
    var s = r.scene;
    hT.textContent = s.name + ' · 能力';
    hS.textContent = s.summary || '';
    hS.style.display = s.summary ? '' : 'none';

    // 3. 能接什么任务
    if (s.keywords && s.keywords.length) {
      var secK = mk('div', 'sc-sec');
      secK.appendChild(mk('div', 'sc-sec-h', '能接什么任务'));
      var chips = mk('div', 'ab-chips');
      s.keywords.forEach(function (k) { chips.appendChild(mk('span', 'ab-chip', k)); });
      secK.appendChild(chips);
      body.appendChild(secK);
    }

    // 4. 功能地图：面板 + 工具条按钮，一条一行、都能点开
    var total = (s.panels || []).length + (s.entries || []).length;
    var secF = mk('div', 'sc-sec');
    secF.appendChild(mk('div', 'sc-sec-h', '现在有哪些功能（' + total + '）'));
    var list = mk('div', 'ab-list');
    (s.panels || []).forEach(function (p) {
      var row = mk('div', 'ab-row');
      row.appendChild(mk('span', 'ab-dot'));
      var m = mk('div', 'ab-main');
      m.appendChild(mk('div', 'ab-name', p.title));
      m.appendChild(mk('div', 'ab-desc', p.kind));
      row.appendChild(m);
      var b = mk('button', 'cfg-btn', '打开'); b.type = 'button';
      b.addEventListener('click', function () { run({ t: 'panel', id: p.id }); });
      row.appendChild(b);
      list.appendChild(row);
    });
    (s.entries || []).forEach(function (e) {
      var row = mk('div', 'ab-row');
      row.appendChild(mk('span', 'ab-dot is-edit'));
      var m = mk('div', 'ab-main');
      m.appendChild(mk('div', 'ab-name', e.label));
      if (e.desc) m.appendChild(mk('div', 'ab-desc', e.desc));
      row.appendChild(m);
      var b = mk('button', 'cfg-btn', e.action && e.action.t === 'call' ? '设置' : '切过去'); b.type = 'button';
      b.addEventListener('click', function () { run(e.action); });
      row.appendChild(b);
      list.appendChild(row);
    });
    secF.appendChild(list);
    body.appendChild(secF);

    // 4.5 引擎那半张：这个场景的 AI 手上真有哪些工具
    // 为什么单独一段：上面的功能地图是「壳能让用户点什么」，这一段是「AI 自己能用什么」，
    // 两个面不重叠。清单来自引擎导出的 JSON（外壳\data\引擎能力.json），壳不维护第二份。
    var eng = s.engine || {};
    var secE = mk('div', 'sc-sec');
    var caps = eng.登记 ? (eng.能力 || []) : [];
    if (caps.length) {
      var byCat = {};
      for (var ci = 0; ci < caps.length; ci++) {
        var cat = caps[ci].分类 || '其他';
        (byCat[cat] = byCat[cat] || []).push(caps[ci]);
      }
      secE.appendChild(mk('div', 'sc-sec-h', '这场景的 AI 能用（' + caps.length + '）' + (eng.可派活 ? ' · 能派活给别的场景' : '')));
      var cl = mk('div', 'ab-list');
      Object.keys(byCat).forEach(function (catName) {
        var row = mk('div', 'ab-row');
        row.appendChild(mk('span', 'ab-dot' + (eng.可派活 ? ' is-edit' : '')));
        var m = mk('div', 'ab-main');
        m.appendChild(mk('div', 'ab-name', catName));
        m.appendChild(mk('div', 'ab-desc', byCat[catName].map(function (c) { return c['名'] + (c['条件'] ? '*' : ''); }).join(' · ')));
        row.appendChild(m);
        cl.appendChild(row);
      });
      secE.appendChild(cl);
      if (caps.some(function (c) { return !!c['条件']; })) {
        secE.appendChild(mk('div', 'sc-file', '* 按条件启用：引擎只报「有条件」，开没开由平台/配置决定（例：Windows 上 bash 不启用）'));
      }
      if (eng.未识别 && eng.未识别.length) {
        secE.appendChild(mk('div', 'sc-file', '⚠ 还没翻译过来的模块：' + eng.未识别.join('、')));
      }
    } else {
      secE.appendChild(mk('div', 'sc-sec-h', '这场景的 AI 能用什么'));
      secE.appendChild(mk('div', 'sc-empty', eng.原因 || '还没读到引擎导出的能力清单'));
    }
    body.appendChild(secE);

    // 5. 常用命令（复制即用）
    if (s.commands && s.commands.length) {
      var secC = mk('div', 'sc-sec');
      secC.appendChild(mk('div', 'sc-sec-h', '常用命令'));
      s.commands.forEach(function (c) {
        var line = mk('div', 'ab-cmd');
        line.appendChild(mk('code', 'ab-cmd-t', c));
        var cp = mk('button', 'cfg-btn', '复制'); cp.type = 'button';
        cp.addEventListener('click', function () {
          var done = function () { toast('已复制', false, 2500); };
          var fail = function () { toast('复制失败：手动选一下这段字', true); };
          try { navigator.clipboard.writeText(c).then(done, fail); } catch (e) { wbWarn(e); fail(); }
        });
        line.appendChild(cp);
        secC.appendChild(line);
      });
      body.appendChild(secC);
    }

    // 6. 脚注：派活打给哪个会话（跨场景派发就是照这个标题）
    if (s.session) body.appendChild(mk('div', 'sc-file', '派发到这个会话：' + s.session));
  }).catch(function (e) {
    hT.textContent = '场景能力';
    body.appendChild(mk('div', 'sc-empty', '读失败：' + String((e && e.message) || e)));
  });

  return Promise.resolve(null);
};

// 场景 id → 弹窗路由（links 卡里 open 写这些名字，比给每个场景起一个具名函数更好维护）
window.__cfgOpen = window.__cfgOpen || {};
['pet', 'life', 'social', 'memory', 'console', 'code-dev', 'pc-cleanup', 'self-review'].forEach(function (sid) {
  window.__cfgOpen['scene-cfg:' + sid] = function () { return window.openSceneCfg(sid); };
  window.__cfgOpen['scene-abil:' + sid] = function () { return window.openSceneAbilities(sid); };
});

/* ══════════════════════════════════════════════════════════════════
   技能进化台（type = "skills-board"，记忆场景右侧抽屉，2026-11-26）
   六个页签：技能 / 建议 / 草稿 / 回测 / 轨迹 / 回收站。左列表右详情，内容铺满。
   数据与写操作全走 工具\skill-evolution.mjs（一条 IPC `skills:call`，动作白名单在主进程），
   渲染层不拼业务逻辑；写操作两步确认，反馈一律顶栏 toast。
   ══════════════════════════════════════════════════════════════════ */
