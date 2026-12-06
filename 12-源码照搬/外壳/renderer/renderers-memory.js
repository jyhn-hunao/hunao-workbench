// 渲染分区 · memory（从 renderers.js 拆出 · 2026-11-27 · M2）
//
// 本组面板：mem-review · mem-inject · mem-decay · mem-entries · skills-board
// 为什么按领域一个文件：renderers.js 已 2.9 万行，改一个面板就是一整文件 diff；
//   同领域的面板一起改、一起 review、一起回滚，比一个类型一个碎文件好找。
//
// ⚠ 本文件**不声明** var renderers = {}（那是 renderers.js 的活），只往上面挂 type；
// ⚠ 顶层声明一律 function，不用 const/let —— ⟳ 会带时间戳重复加载本文件，重复声明会直接报错；
// ⚠ 加载顺序：renderers.js 在前（建对象 + 共享 helper），本文件在后（挂 type）。
//
/* global el, renderers, wbWarn */
renderers['mem-review'] = (body, meta, head) => {
  body.classList.add('memrv-body');
  body.innerHTML = '';

  const A = window.app && window.app.memReview;
  if (!A || typeof A.list !== 'function') {
    body.appendChild(el('div', 'memrv-empty', '这个宿主没有「待复核」接口（preload / main 还是旧的）—— 重启一次工作台。'));
    return () => {};
  }

  let disposed = false;

  const bar = el('div', 'memrv-bar');
  const sum = el('div', 'memrv-sum', '读取中…');
  const bRefresh = el('button', 'memrv-btn', '刷新');
  bRefresh.type = 'button';
  bRefresh.addEventListener('click', () => { load(); });
  bar.appendChild(sum);
  bar.appendChild(bRefresh);

  const list = el('div', 'memrv-list');
  body.appendChild(bar);
  body.appendChild(list);

  function rowOf(p, it) {
    const row = el('div', 'memrv-row');
    const main = el('div', 'memrv-main');
    const l1 = el('div', 'memrv-l1');
    l1.appendChild(el('b', 'memrv-proj', p.name));
    l1.appendChild(el('span', 'memrv-rel', it.rel));
    main.appendChild(l1);
    main.appendChild(el('div', 'memrv-l2', (it.time || '') + (it.gits && it.gits.length ? ' · git：' + it.gits.join('；') : '')));
    row.appendChild(main);

    const acts = el('div', 'memrv-acts');
    const keepBtn = el('button', 'memrv-btn memrv-keep', '保持归档');
    keepBtn.title = '确认已过时：从待复核队列移除这条，归档文件保留';
    keepBtn.addEventListener('click', () => { act(keepBtn, p, it, 'keep'); });
    const restoreBtn = el('button', 'memrv-btn memrv-restore', '恢复');
    restoreBtn.title = '内容仍有效：移回原目录；失效证据剔除，全失效则写 no_evidence 待补证';
    restoreBtn.addEventListener('click', () => { act(restoreBtn, p, it, 'restore'); });
    const openBtn = el('button', 'memrv-btn memrv-ghost', '打开');
    openBtn.title = '用系统程序打开归档文件，看原文后再决定';
    openBtn.addEventListener('click', () => { open(openBtn, p, it); });
    acts.appendChild(keepBtn);
    acts.appendChild(restoreBtn);
    acts.appendChild(openBtn);
    row.appendChild(acts);
    return row;
  }

  async function act(btn, p, it, kind) {
    btn.disabled = true;
    let r = null;
    try { r = await A.act({ root: p.root, rel: it.rel, act: kind }); } catch (e) { console.warn('[mem-review] 操作失败', e); r = null; }
    if (window.__tbsToast) window.__tbsToast(r && r.ok ? (r.out || (kind === 'keep' ? '已保持归档' : '已恢复')) : ('操作没成：' + ((r && r.err) || '未知')), !(r && r.ok), 8000);
    btn.disabled = false;
    load();
  }

  async function open(btn, p, it) {
    btn.disabled = true;
    let r = null;
    try { r = await A.open({ root: p.root, rel: it.rel }); } catch (e) { console.warn('[mem-review] 打开失败', e); r = null; }
    if (window.__tbsToast) window.__tbsToast(r && r.ok ? '已打开归档文件' : ('打开没成：' + ((r && r.err) || '未知')), !(r && r.ok), 8000);
    btn.disabled = false;
  }

  async function load() {
    if (disposed) return;
    let r = null;
    try { r = await A.list(); } catch (e) { console.warn('[mem-review] 列失败', e); r = null; }
    if (disposed) return;
    const projects = (r && r.ok && r.projects) || [];
    const total = (r && r.total) || 0;
    sum.textContent = total ? ('待复核 ' + total + ' 条 · ' + projects.length + ' 个项目') : '没有待复核条目（自动归档都先在这里过一遍）';
    list.innerHTML = '';
    if (!projects.length) {
      list.appendChild(el('div', 'memrv-empty', '队列是空的：没有待确认的自动归档。'));
      return;
    }
    projects.forEach((p) => p.items.forEach((it) => list.appendChild(rowOf(p, it))));
  }

  load();
  return () => { disposed = true; };
};

/* ══════════════════════════════════════════════════════════════════
   记忆 · 注入台账（type = "mem-inject"，右侧抽屉，2026-11-25）
   为什么要有这块：memory-recall.jsonl 一行一轮只记 scene/panel/bytes，
   正文刻意不落盘（含人格卡、§〇、项目路径）⇒ 界面上看不出「这块面板到底
   注入了什么、有没有注入」。这里只做展示：台账与 dry-run 预览都来自
   工具\memory-injection-ledger.mjs（同一条 IPC），渲染层不拼注入文本 —— 真源是
   插件\记忆回响\index.js 的 build，改口径只改那一处。
   ══════════════════════════════════════════════════════════════════ */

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

renderers['skills-board'] = (body, meta, head) => {
  body.classList.add('skevo-body');
  body.innerHTML = '';

  const A = window.app && window.app.skills;
  if (!A || typeof A.call !== 'function') {
    body.appendChild(el('div', 'skevo-empty', '这个宿主没有「技能进化」接口（preload / main 还是旧的）—— 重启一次工作台。'));
    return () => {};
  }

  let disposed = false;
  let modal = null;
  const S = {
    tab: 'skills',
    sel: {},
    cache: {},
    ws: String((meta && (meta.projectRoot || meta.root || meta.workspace || meta.cwd || meta.project)) || ''),
  };
  const TABS = [['skills', '技能'], ['suggestions', '建议'], ['drafts', '草稿'], ['runs', '回测'], ['traj', '轨迹'], ['trash', '回收站']];

  // ---- 1. 小工具：调用 / 提示 / 按钮 / 两步确认 / 弹层 ----
  function api(action, opt) {
    return A.call(action, Object.assign({ workspace: S.ws }, opt || {})).then(
      (r) => r || { ok: false, err: '空返回' },
      (e) => ({ ok: false, err: String((e && e.message) || e) })
    );
  }
  function toast(msg, bad) { if (window.__tbsToast) window.__tbsToast(msg, !!bad, bad ? 8000 : 4000); }
  function chip(text, cls) { return el('span', 'skevo-chip' + (cls ? ' ' + cls : ''), text); }
  function mkBtn(label, cls, fn) {
    const b = el('button', 'skevo-btn' + (cls ? ' ' + cls : ''), label);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  }
  function kv(k, v) {
    const d = el('div', 'skevo-kv');
    const b = el('b', '', k + '：');
    d.appendChild(b);
    d.appendChild(document.createTextNode(String(v == null ? '' : v)));
    return d;
  }
  function h(t) { return el('div', 'skevo-h', t); }
  function empty(t) { return el('div', 'skevo-empty', t); }

  // 两步确认：第一次点改文案 + 变红，3 秒内再点才真执行（破坏性动作不许一键完成）
  function arm(btn, label2, fn) {
    let armed = false;
    let timer = null;
    const orig = btn.textContent;
    btn.addEventListener('click', () => {
      if (!armed) {
        armed = true;
        btn.textContent = label2;
        btn.classList.add('err');
        timer = setTimeout(() => { armed = false; btn.textContent = orig; btn.classList.remove('err'); }, 3500);
        return;
      }
      clearTimeout(timer);
      armed = false;
      btn.textContent = orig;
      btn.classList.remove('err');
      fn();
    });
    return btn;
  }

  function openModal(title, sub, text, onSave, saveLabel) {
    closeModal();
    const mask = el('div', 'skevo-mask');
    const box = el('div', 'skevo-modal');
    const hd = el('div', 'skevo-modal-h');
    hd.appendChild(el('b', '', title));
    hd.appendChild(el('span', 'grow', sub || ''));
    const x = mkBtn('关闭', 'ghost', closeModal);
    hd.appendChild(x);
    const ta = el('textarea');
    ta.value = text == null ? '' : String(text);
    ta.spellcheck = false;
    const foot = el('div', 'skevo-acts');
    const save = el('button', 'skevo-btn ok', saveLabel || '保存');
    save.type = 'button';
    save.addEventListener('click', async () => {
      save.disabled = true;
      const ok = await onSave(ta.value);
      save.disabled = false;
      if (ok) closeModal();
    });
    foot.appendChild(save);
    box.appendChild(hd);
    box.appendChild(ta);
    box.appendChild(foot);
    mask.appendChild(box);
    body.appendChild(mask);
    modal = mask;
    setTimeout(() => { try { ta.focus(); } catch (e) { wbWarn(e); } }, 50);
  }
  function closeModal() { if (modal && modal.parentNode) modal.parentNode.removeChild(modal); modal = null; }

  // 定制卡片（非 textarea 型）：标题 + 关闭 + 自建内容区
  function openCard(title, sub, build) {
    closeModal();
    const mask = el('div', 'skevo-mask');
    const box = el('div', 'skevo-modal skevo-modal-wide');
    const hd = el('div', 'skevo-modal-h');
    hd.appendChild(el('b', '', title));
    hd.appendChild(el('span', 'grow', sub || ''));
    hd.appendChild(mkBtn('关闭', 'ghost', closeModal));
    const bd = el('div', 'skevo-card-bd');
    box.appendChild(hd);
    box.appendChild(bd);
    mask.appendChild(box);
    body.appendChild(mask);
    modal = mask;
    build(bd, closeModal);
  }

  // ---- 1.5 采集器卡片：装 / 开关 / 阈值 / 待复盘收进（常驻入口，不藏进页签）----
  const COL = { status: null };
  async function openCollector() {
    const r = await api('pluginStatus', {});
    if (r.err && r.ok === false) { toast(r.err, true); return; }
    COL.status = r;
    const cfg = r.settings || {};
    openCard('采集器', '每轮对话后打分，够格才落「待复盘」', (bd) => {
      const tags = el('div', 'skevo-acts');
      tags.appendChild(chip(r.active ? '已生效' : (r.installed ? '已落位 · 未登记' : '未安装'), r.active ? 'ok' : 'warn'));
      tags.appendChild(chip('待复盘 ' + (r.toReview || 0) + ' 条', (r.toReview || 0) > 0 ? 'warn' : ''));
      tags.appendChild(chip(COL.status && COL.status.installed ? '插件在 profile' : '插件不在 profile'));
      bd.appendChild(tags);
      if (!r.active) bd.appendChild(el('div', 'skevo-note', '未安装时不会自动记录轨迹：得手动用「轨迹」页签里的复盘批写，或点下面「安装采集器」。'));

      const form = el('div', 'skevo-card-form');
      form.appendChild(el('div', 'skevo-h', '打分与保留'));
      const mk = (label, cur, unit, key) => {
        const line = el('div', 'skevo-form-line');
        line.appendChild(el('span', 'skevo-form-lb', label));
        const inp = el('input');
        inp.type = 'number';
        inp.value = String(cur);
        inp.dataset.key = key;
        line.appendChild(inp);
        line.appendChild(el('span', 'skevo-form-unit', unit));
        form.appendChild(line);
        return inp;
      };
      const thIn = mk('阈值（分），达到才复盘', cfg.threshold || 5, '分', 'threshold');
      const stIn = mk('单轮最多记多少步', cfg.maxSteps || 40, '步', 'maxSteps');
      const kdIn = mk('待复盘保留', cfg.keepDays || 14, '天', 'keepDays');
      const swWrap = el('div', 'skevo-form-line');
      swWrap.appendChild(el('span', 'skevo-form-lb', '采集开关'));
      let enabled = cfg.enabled !== false;
      const swBtn = mkBtn(enabled ? '开（点击停用）' : '关（点击启用）', enabled ? 'ok' : 'warn', () => {
        enabled = !enabled;
        swBtn.textContent = enabled ? '开（点击停用）' : '关（点击启用）';
        swBtn.className = 'skevo-btn ' + (enabled ? 'ok' : 'warn');
      });
      swWrap.appendChild(swBtn);
      form.appendChild(swWrap);
      bd.appendChild(form);

      const acts = el('div', 'skevo-acts');
      acts.appendChild(mkBtn('保存设置', 'ok', async () => {
        const rr = await api('pluginSettings', {
          enabled: enabled, threshold: Number(thIn.value) || 5,
          maxSteps: Number(stIn.value) || 40, keepDays: Number(kdIn.value) || 14,
        });
        if (rr.ok === false) { toast(rr.err || '保存失败', true); return; }
        toast('设置已保存，下一轮生效');
        closeModal();
      }));
      acts.appendChild(mkBtn('收进待复盘', '', async () => {
        const rr = await api('collect', {});
        if (rr.ok === false) { toast(rr.err || '收不进', true); return; }
        const n = (rr.added != null ? rr.added : rr.count) || 0;
        toast('已收进 ' + n + ' 条');
        closeModal();
        S.cache = {};
        loadTab(true);
      }));
      if (r.installed) {
        acts.appendChild(arm(mkBtn('卸载采集器', 'ghost', async () => {
          const rr = await api('pluginUninstall', {});
          if (rr.ok === false) { toast(rr.err || '卸载失败', true); return; }
          toast('已从 patch 摘除；重启整壳后不再采集');
          closeModal();
        }), '再点一次确认卸载?'));
      } else {
        acts.appendChild(mkBtn('安装采集器', 'ok', async () => {
          const rr = await api('pluginInstall', {});
          if (rr.ok === false) { toast(rr.err || '安装失败', true); return; }
          toast('采集器已落位；重启整壳才生效（双击 启动.vbs）', false, 12000);
          closeModal();
        }));
      }
      bd.appendChild(acts);
      bd.appendChild(el('div', 'skevo-note', '插件在引擎启动时加载：装 / 卸都要重启整壳，⛔ 只重启引擎会让 token 失效。路径：' + (r.plugin || '—')));
    });
  }


  // ---- 2. 骨架：统计条 / 页签 / 左列表 / 右详情 ----
  const bar = el('div', 'skevo-bar');
  const sum = el('div', 'skevo-sum', '读取中…');
  const bRefresh = mkBtn('刷新', '', () => { S.cache = {}; loadTab(true); });
  const bCollector = mkBtn('采集器', 'ghost', openCollector);
  bar.appendChild(sum);
  bar.appendChild(bCollector);
  bar.appendChild(bRefresh);

  const tabBar = el('div', 'skevo-tabs');
  const tabEls = {};
  TABS.forEach((pair) => {
    const t = el('button', 'skevo-tab', pair[1]);
    t.type = 'button';
    t.dataset.tab = pair[0];
    t.addEventListener('click', () => switchTab(pair[0]));
    tabEls[pair[0]] = t;
    tabBar.appendChild(t);
  });

  const split = el('div', 'skevo-split');
  const listEl = el('div', 'skevo-list');
  const detailEl = el('div', 'skevo-detail');
  split.appendChild(listEl);
  split.appendChild(detailEl);
  body.appendChild(bar);
  body.appendChild(tabBar);
  body.appendChild(split);

  function paintTabs() {
    TABS.forEach((pair) => {
      const on = S.tab === pair[0];
      tabEls[pair[0]].classList.toggle('on', on);
    });
  }
  function paintSum() {
    const ov = S.cache.skills && S.cache.skills.ov;
    if (!ov || !ov.ok) { sum.textContent = ov && ov.err ? ('读不到：' + ov.err) : '读取中…'; return; }
    const c = ov.counts || {};
    sum.textContent = '技能 ' + (c.skills || 0) + (c.shadowed ? '（遮蔽 ' + c.shadowed + '）' : '') +
      ' · 建议 ' + (c.pending || 0) + ' · 草稿 ' + (c.drafts || 0) + ' · 待复盘 ' + (c.toReview || 0) +
      ' · 用例 ' + (c.cases || 0) + ' · 回收站 ' + (c.trash || 0);
    const warn = [];
    if (c.pending) warn.push('建议 ' + c.pending);
    if (c.toReview) warn.push('待复盘 ' + c.toReview);
    if (c.drafts) warn.push('草稿 ' + c.drafts);
    sum.title = warn.length ? ('需要你看一眼：' + warn.join(' / ')) : '';
  }

  function switchTab(tab) {
    if (S.tab === tab) return;
    S.tab = tab;
    paintTabs();
    loadTab(false);
  }
  function loadTab(refresh) {
    if (S.tab === 'skills') return renderSkills(refresh);
    if (S.tab === 'suggestions') return renderSuggestions(refresh);
    if (S.tab === 'drafts') return renderDrafts(refresh);
    if (S.tab === 'runs') return renderRuns(refresh);
    if (S.tab === 'traj') return renderTraj(refresh);
    return renderTrash(refresh);
  }

  // ---- 3. 技能页 ----
  async function ensureSkills(refresh) {
    if (S.cache.skills && !refresh) return S.cache.skills;
    const ov = await api('overview');
    const ls = await api('list');
    S.cache.skills = { ov, list: ls };
    return S.cache.skills;
  }
  async function renderSkills(refresh) {
    const c = await ensureSkills(refresh);
    if (disposed) return;
    paintSum();
    const ls = c.list;
    listEl.innerHTML = '';
    const skills = (ls && ls.ok && ls.skills) || [];
    if (!ls || !ls.ok) {
      listEl.appendChild(empty('读不到技能列表：' + ((ls && ls.err) || '未知')));
      detailEl.innerHTML = '';
      return;
    }
    if (!skills.length) {
      listEl.appendChild(empty('四个技能根里还没有技能。'));
      detailEl.innerHTML = '';
      return;
    }
    let sel = S.sel.skills;
    if (!sel || !skills.some((s) => s.key === sel)) sel = skills[0].key;
    S.sel.skills = sel;
    skills.forEach((s) => {
      const st = s.stats || {};
      const row = el('div', 'skevo-row' + (s.key === sel ? ' on' : ''));
      const l1 = el('div', 'skevo-l1');
      l1.appendChild(el('b', '', s.name));
      l1.appendChild(s.shadowedBy ? chip('被遮蔽', 'warn') : chip(s.root, s.root.indexOf('project') === 0 ? 'accent' : ''));
      if (st.open) l1.appendChild(chip('建议 ' + st.open, 'warn'));
      if (st.cases) l1.appendChild(chip('用例 ' + st.cases));
      if (st.lastPassRate !== undefined) l1.appendChild(chip('过 ' + Math.round(st.lastPassRate * 100) + '%', st.lastPassRate >= 0.9 ? 'ok' : 'warn'));
      row.appendChild(l1);
      row.appendChild(el('div', 'skevo-l2', s.description || '（没写 description：模型不知道什么时候用它）'));
      row.addEventListener('click', () => { S.sel.skills = s.key; renderSkills(false); });
      listEl.appendChild(row);
    });
    await paintSkillDetail(sel);
  }

  async function paintSkillDetail(key) {
    detailEl.innerHTML = '';
    detailEl.appendChild(empty('读取中…'));
    const d = await api('get', { key });
    if (disposed || S.tab !== 'skills' || S.sel.skills !== key) return;
    detailEl.innerHTML = '';
    if (!d.ok || !d.skill) { detailEl.appendChild(empty('读不到：' + ((d && d.err) || '未知'))); return; }
    const s = d.skill;

    const title = el('div', 'skevo-l1');
    title.appendChild(el('b', '', s.name));
    title.appendChild(chip(s.root));
    if (s.shadowedBy) title.appendChild(chip('被 ' + s.shadowedBy + ' 遮蔽', 'warn'));
    detailEl.appendChild(title);
    detailEl.appendChild(kv('路径', s.path));
    detailEl.appendChild(kv('大小', (s.bytes || 0) + ' 字节 · 改于 ' + String(s.mtime || '').replace('T', ' ').slice(0, 19)));
    if (s.description) detailEl.appendChild(el('div', 'skevo-l2', s.description));

    // 3.1 两个开关直接写 frontmatter（模型可调用 / 菜单可见）
    const fields = el('div', '');
    fields.appendChild(h('可调用性'));
    const fModel = el('label', 'skevo-field');
    const cModel = el('input');
    cModel.type = 'checkbox';
    cModel.checked = s.modelInvocable !== false;
    fModel.appendChild(cModel);
    fModel.appendChild(el('span', '', '模型可以自动调用（关掉 = 只在 /菜单 里出现）'));
    const fUser = el('label', 'skevo-field');
    const cUser = el('input');
    cUser.type = 'checkbox';
    cUser.checked = s.userInvocable !== false;
    fUser.appendChild(cUser);
    fUser.appendChild(el('span', '', '用户在 /菜单 里能看到'));
    fields.appendChild(fModel);
    fields.appendChild(fUser);
    function saveInvoke() {
      api('invoke', { key: s.key, hash: s.hash, model: cModel.checked, user: cUser.checked }).then((r) => {
        if (r && r.ok) { toast('已改可调用性'); S.cache = {}; renderSkills(true); }
        else toast('没改成：' + ((r && r.err) || '未知'), true);
      });
    }
    cModel.addEventListener('change', saveInvoke);
    cUser.addEventListener('change', saveInvoke);
    detailEl.appendChild(fields);

    // 3.2 动作：编辑 / 打开 / 删除（删除两步确认 + 提示进回收站）
    const acts = el('div', 'skevo-acts');
    acts.appendChild(mkBtn('编辑 SKILL.md', '', () => {
      openModal('编辑 ' + s.name, '保存会过 hash 栅栏并留一个版本；正文含 frontmatter', s.content, async (text) => {
        if (!text.trim()) { toast('正文是空的', true); return false; }
        if (text === s.content) { toast('没有改动'); return true; }
        const r = await api('save', { key: s.key, hash: s.hash, content: text });
        if (r && r.ok) { toast('已保存 · 版本 ' + r.version); S.cache = {}; renderSkills(true); return true; }
        toast('没存成：' + ((r && r.err) || '未知'), true);
        return false;
      }, '保存');
    }));
    acts.appendChild(mkBtn('用系统程序打开', 'ghost', () => {
      api('open', { key: s.key }).then((r) => toast(r && r.ok ? '已打开' : ('打不开：' + ((r && r.err) || '未知')), !(r && r.ok)));
    }));
    acts.appendChild(arm(mkBtn('删除', 'err', () => {}), '再点一次进回收站', () => {
      api('remove', { key: s.key, hash: s.hash }).then((r) => {
        if (r && r.ok) { toast('已移进回收站：' + (r.trashedTo || '') + '（可还原）'); S.cache = {}; renderSkills(true); }
        else toast('没删成：' + ((r && r.err) || '未知'), true);
      });
    }));
    detailEl.appendChild(acts);

    // 3.3 正文
    detailEl.appendChild(h('正文'));
    detailEl.appendChild(el('div', 'skevo-pre', s.content || '（空）'));

    // 3.4 版本：点「回滚」两步确认，回滚本身也会再留一个版本
    const vers = d.versions || [];
    detailEl.appendChild(h('版本（' + vers.length + '）'));
    if (!vers.length) detailEl.appendChild(empty('还没有版本：第一次编辑/采纳后才会有。'));
    vers.slice(0, 12).forEach((v) => {
      const row = el('div', 'skevo-step');
      row.appendChild(el('span', 'k', String(v.createdAt || '').replace('T', ' ').slice(5, 16)));
      const t = el('span', 't', (v.reason || '') + ' · ' + String(v.id || '').slice(-8) + ' · ' + (v.bytes || 0) + 'B');
      row.appendChild(t);
      const back = arm(mkBtn('回滚', 'warn', () => {}), '确认回滚', () => {
        api('versionRestore', { key: s.key, id: v.id, hash: s.hash }).then((r) => {
          if (r && r.ok) { toast('已回滚到 ' + String(v.id).slice(-8)); S.cache = {}; renderSkills(true); }
          else toast('回滚失败：' + ((r && r.err) || '未知'), true);
        });
      });
      row.appendChild(back);
      detailEl.appendChild(row);
    });
  }

  // ---- 4. 建议页 ----
  async function renderSuggestions(refresh) {
    if (!S.cache.sug || refresh) S.cache.sug = await api('suggestions');
    if (disposed) return;
    paintSum();
    const d = S.cache.sug;
    listEl.innerHTML = '';
    const arr = (d && d.ok && d.suggestions) || [];
    if (!d || !d.ok) { listEl.appendChild(empty('读不到建议：' + ((d && d.err) || '未知'))); detailEl.innerHTML = ''; return; }
    if (!arr.length) {
      listEl.appendChild(empty('还没有建议。\n轨迹收编后由 AI 复盘产出；也可以手动建。'));
      detailEl.innerHTML = '';
      return;
    }
    let sel = S.sel.sug;
    if (!sel || !arr.some((s) => s.id === sel)) sel = arr[0].id;
    S.sel.sug = sel;
    arr.forEach((s) => {
      const row = el('div', 'skevo-row' + (s.id === sel ? ' on' : ''));
      const l1 = el('div', 'skevo-l1');
      l1.appendChild(el('b', '', s.skillName));
      l1.appendChild(chip(s.action === 'create' ? '新建' : '修改', s.action === 'create' ? 'accent' : ''));
      l1.appendChild(chip(String(Math.round((s.confidence || 0) * 100)) + '%', s.confidence >= 0.8 ? 'ok' : 'warn'));
      l1.appendChild(chip(statusText(s.status), statusClass(s.status)));
      row.appendChild(l1);
      row.appendChild(el('div', 'skevo-l2', s.summary || ''));
      row.addEventListener('click', () => { S.sel.sug = s.id; renderSuggestions(false); });
      listEl.appendChild(row);
    });
    await paintSuggestionDetail(sel);
  }
  function statusText(st) {
    return ({ pending: '待处理', drafting: '起草中', review: '待审草稿', adopted: '已采纳', dismissed: '已弃', expired: '已过期', invalidated: '已失效' })[st] || st;
  }
  function statusClass(st) {
    if (st === 'adopted') return 'ok';
    if (st === 'pending' || st === 'drafting') return 'warn';
    if (st === 'review') return 'accent';
    return '';
  }

  async function paintSuggestionDetail(id) {
    detailEl.innerHTML = '';
    detailEl.appendChild(empty('读取中…'));
    const d = await api('suggestion', { id });
    if (disposed || S.tab !== 'suggestions' || S.sel.sug !== id) return;
    detailEl.innerHTML = '';
    if (!d.ok || !d.suggestion) { detailEl.appendChild(empty('读不到：' + ((d && d.err) || '未知'))); return; }
    const s = d.suggestion;
    const title = el('div', 'skevo-l1');
    title.appendChild(el('b', '', s.skillName));
    title.appendChild(chip(s.action === 'create' ? '新建' : '修改'));
    title.appendChild(chip(statusText(s.status), statusClass(s.status)));
    title.appendChild(chip('置信 ' + Math.round((s.confidence || 0) * 100) + '%'));
    detailEl.appendChild(title);
    detailEl.appendChild(kv('摘要', s.summary || ''));
    if (s.rationale) detailEl.appendChild(kv('理由', s.rationale));
    if ((s.signals || []).length) {
      const row = el('div', 'skevo-acts');
      (s.signals || []).forEach((g) => row.appendChild(chip(signalText(g), 'warn')));
      detailEl.appendChild(h('信号'));
      detailEl.appendChild(row);
    }
    if (s.expiresAt) detailEl.appendChild(kv('过期', String(s.expiresAt).replace('T', ' ').slice(0, 16)));
    if (s.lastError) detailEl.appendChild(kv('上次失败', s.lastError));

    const traj = d.trajectories || [];
    detailEl.appendChild(h('证据（' + traj.length + ' 条轨迹）'));
    if (!traj.length) detailEl.appendChild(empty('证据轨迹已被清理，只剩摘要。'));
    traj.forEach((t) => {
      detailEl.appendChild(kv('轨迹', (t.sessionTitle || t.id) + ' · ' + (t.steps || []).length + ' 步'));
      const box = el('div', 'skevo-steps');
      (t.steps || []).slice(0, 12).forEach((st) => {
        const r = el('div', 'skevo-step' + (st.kind === 'tool' && st.ok === false ? ' bad' : ''));
        r.appendChild(el('span', 'k', st.kind === 'tool' ? (st.name || '工具') : (st.kind === 'user' ? '用户' : '助手')));
        r.appendChild(el('span', 't', st.text || st.args || ''));
        box.appendChild(r);
      });
      detailEl.appendChild(box);
    });

    const acts = el('div', 'skevo-acts');
    if (s.status === 'pending' || s.status === 'review') {
      acts.appendChild(mkBtn('让 AI 起草', 'ok', () => {
        api('todo', { scene: '记忆', kind: 'draft', id: s.id }).then((r) => {
          if (r && r.ok) { toast(r.msg || '已把起草任务写进记忆场景（下一轮它会看到）'); S.cache = {}; renderSuggestions(true); }
          else toast('没派成：' + ((r && r.err) || '未知'), true);
        });
      }));
    }
    if (s.status === 'review' && s.draftId) {
      acts.appendChild(mkBtn('去看草稿', '', () => { S.sel.draft = s.draftId; switchTab('drafts'); }));
    }
    acts.appendChild(arm(mkBtn('弃掉', 'warn', () => {}), '确认弃掉（6 小时内同会话不再提', () => {
      api('suggestionAct', { id: s.id, act: '弃' }).then((r) => {
        if (r && r.ok) { toast('已弃'); S.cache = {}; renderSuggestions(true); }
        else toast('没成：' + ((r && r.err) || '未知'), true);
      });
    }));
    acts.appendChild(arm(mkBtn('删除', 'err', () => {}), '确认删除（记录就没了', () => {
      api('suggestionAct', { id: s.id, act: '删' }).then((r) => {
        if (r && r.ok) { toast('已删除'); S.cache = {}; renderSuggestions(true); }
        else toast('没删成：' + ((r && r.err) || '未知'), true);
      });
    }));
    detailEl.appendChild(acts);
  }
  function signalText(g) {
    return ({ correction: '被纠正', directive: '给了规矩', 'tool-failure': '工具失败', 'approach-change': '改了做法', procedure: '多步流程', 'skill-gap': '技能缺口', 'skill-misleading': '技能误导', success: '一次成功' })[g] || g;
  }

  // ---- 5. 草稿页 ----
  async function renderDrafts(refresh) {
    if (!S.cache.draft || refresh) S.cache.draft = await api('drafts');
    if (disposed) return;
    paintSum();
    const d = S.cache.draft;
    listEl.innerHTML = '';
    const arr = ((d && d.ok && d.drafts) || []).filter((x) => x.status === 'ready');
    if (!d || !d.ok) { listEl.appendChild(empty('读不到草稿：' + ((d && d.err) || '未知'))); detailEl.innerHTML = ''; return; }
    if (!arr.length) { listEl.appendChild(empty('没有待审草稿。\n在建议页点「让 AI 起草」后会出现在这里。')); detailEl.innerHTML = ''; return; }
    let sel = S.sel.draft;
    if (!sel || !arr.some((x) => x.id === sel)) sel = arr[0].id;
    S.sel.draft = sel;
    arr.forEach((x) => {
      const row = el('div', 'skevo-row' + (x.id === sel ? ' on' : ''));
      const l1 = el('div', 'skevo-l1');
      l1.appendChild(el('b', '', x.skillName));
      l1.appendChild(chip(x.action === 'create' ? '新建' : '修改', 'accent'));
      if ((x.runIds || []).length) l1.appendChild(chip('已回测 ' + x.runIds.length));
      row.appendChild(l1);
      row.appendChild(el('div', 'skevo-l2', x.notes || ('改 ' + ((x.changes || []).length) + ' 处')));
      row.addEventListener('click', () => { S.sel.draft = x.id; renderDrafts(false); });
      listEl.appendChild(row);
    });
    await paintDraftDetail(sel);
  }

  async function paintDraftDetail(id) {
    detailEl.innerHTML = '';
    detailEl.appendChild(empty('读取中…'));
    const d = await api('draft', { id });
    if (disposed || S.tab !== 'drafts' || S.sel.draft !== id) return;
    detailEl.innerHTML = '';
    if (!d.ok || !d.draft) { detailEl.appendChild(empty('读不到：' + ((d && d.err) || '未知'))); return; }
    const x = d.draft;
    const title = el('div', 'skevo-l1');
    title.appendChild(el('b', '', x.skillName));
    title.appendChild(chip(x.action === 'create' ? '新建' : '修改'));
    title.appendChild(chip('草稿 ' + String(x.hash || '').slice(0, 8)));
    detailEl.appendChild(title);
    if (x.notes) detailEl.appendChild(kv('说明', x.notes));
    if ((x.changes || []).length) {
      detailEl.appendChild(h('改了什么'));
      x.changes.forEach((c) => detailEl.appendChild(kv('·', c)));
    }
    const runs = d.runs || [];
    if (runs.length) {
      detailEl.appendChild(h('绑定的回测'));
      runs.forEach((r) => detailEl.appendChild(kv('回测', runText(r))));
    }
    detailEl.appendChild(h('正文'));
    detailEl.appendChild(el('div', 'skevo-pre', x.content || '（空）'));

    const acts = el('div', 'skevo-acts');
    acts.appendChild(arm(mkBtn('采纳（写回 SKILL.md）', 'ok', () => {}), '确认采纳（会留版本）', () => {
      api('adopt', { id: x.id }).then((r) => {
        if (r && r.ok) { toast('已采纳 · 版本 ' + (r.version || '')); S.cache = {}; renderDrafts(true); }
        else toast('采纳失败：' + ((r && r.err) || '未知'), true);
      });
    }));
    acts.appendChild(mkBtn('改正文', '', () => {
      openModal('改草稿 · ' + x.skillName, '只改草稿，不碰线上 SKILL.md', x.content, async (text) => {
        if (!text.trim()) { toast('正文是空的', true); return false; }
        const r = await api('draftAct', { id: x.id, content: text });
        if (r && r.ok) { toast('草稿已更新'); S.cache = {}; renderDrafts(true); return true; }
        toast('没改成：' + ((r && r.err) || '未知'), true);
        return false;
      }, '保存草稿');
    }));
    acts.appendChild(arm(mkBtn('弃掉', 'warn', () => {}), '确认弃掉', () => {
      api('draftAct', { id: x.id, act: '弃' }).then((r) => {
        if (r && r.ok) { toast('已弃'); S.cache = {}; renderDrafts(true); }
        else toast('没成：' + ((r && r.err) || '未知'), true);
      });
    }));
    acts.appendChild(mkBtn('让 AI 跑一轮回测', 'ghost', () => {
      api('todo', { scene: '记忆', kind: 'run', id: x.id, skillName: x.skillName }).then((r) => {
        toast(r && r.ok ? (r.msg || '已写进记忆场景') : ('没派成：' + ((r && r.err) || '未知')), !(r && r.ok));
      });
    }));
    detailEl.appendChild(acts);
  }
  function runText(r) {
    const t = r.target || {};
    const target = t.kind === 'draft' ? '草稿' : (t.kind === 'version' ? '历史版' : (t.kind === 'none' ? '无技能' : '当前版'));
    const sc = r.score === undefined ? '' : (' · 分 ' + Math.round(r.score * 100));
    return target + ' · ' + (r.status || '') + sc + ' · ' + ((r.progress && r.progress.done) || 0) + '/' + ((r.progress && r.progress.total) || 0) + ' · ' + String(r.startedAt || '').slice(5, 16).replace('T', ' ');
  }

  // ---- 6. 回测页 ----
  async function renderRuns(refresh) {
    if (!S.cache.run || refresh) S.cache.run = await api('runs');
    if (disposed) return;
    paintSum();
    const d = S.cache.run;
    listEl.innerHTML = '';
    const arr = (d && d.ok && d.runs) || [];
    if (!d || !d.ok) { listEl.appendChild(empty('读不到回测：' + ((d && d.err) || '未知'))); detailEl.innerHTML = ''; return; }
    if (!arr.length) { listEl.appendChild(empty('还没跑过回测。\n在草稿页点「让 AI 跑一轮回测」，或在技能页先建用例。')); detailEl.innerHTML = ''; return; }
    arr.forEach((r) => {
      const row = el('div', 'skevo-row' + (r.id === S.sel.run ? ' on' : ''));
      const l1 = el('div', 'skevo-l1');
      l1.appendChild(el('b', '', r.skillName));
      l1.appendChild(chip(r.status === 'completed' ? '完成' : (r.status === 'running' ? '跑着' : r.status), r.status === 'completed' ? 'ok' : (r.status === 'running' ? 'warn' : 'err')));
      if (r.score !== undefined) l1.appendChild(chip('分 ' + Math.round(r.score * 100), r.score >= 0.9 ? 'ok' : 'warn'));
      row.appendChild(l1);
      row.appendChild(el('div', 'skevo-l2', runText(r)));
      row.addEventListener('click', () => { S.sel.run = r.id; paintRunDetail(r); });
      listEl.appendChild(row);
    });
    S.sel.run = arr[0] && (!S.sel.run || !arr.some((r) => r.id === S.sel.run)) ? arr[0].id : S.sel.run;
    const first = arr.find((r) => r.id === S.sel.run) || arr[0];
    if (first) paintRunDetail(first);
  }

  function paintRunDetail(r) {
    detailEl.innerHTML = '';
    const title = el('div', 'skevo-l1');
    title.appendChild(el('b', '', r.skillName));
    title.appendChild(chip(r.status, r.status === 'completed' ? 'ok' : 'warn'));
    if (r.score !== undefined) title.appendChild(chip('分 ' + Math.round(r.score * 100)));
    if (r.passRate !== undefined) title.appendChild(chip('过 ' + Math.round(r.passRate * 100) + '%'));
    detailEl.appendChild(title);
    detailEl.appendChild(kv('目标', runText(r)));
    if (r.model) detailEl.appendChild(kv('模型', (r.model.provider || '') + '/' + (r.model.model || '')));
    if (r.error) detailEl.appendChild(kv('错误', r.error));
    const results = r.results || [];
    detailEl.appendChild(h('用例结果（' + results.length + '/' + ((r.progress && r.progress.total) || 0) + '）'));
    if (!results.length) detailEl.appendChild(empty('还没写结果（回测在进行中，或被打断）。'));
    results.forEach((c) => {
      const box = el('div', 'skevo-run');
      const hd = el('div', 'skevo-run-h');
      hd.appendChild(chip(c.verdict === 'pass' ? '过' : '不过', c.verdict === 'pass' ? 'ok' : 'err'));
      hd.appendChild(chip('分 ' + Math.round((c.score || 0) * 100)));
      if (!c.fullyGraded) hd.appendChild(chip('未全评', 'warn'));
      hd.appendChild(el('span', 'grow', String(c.caseId || '').slice(0, 8)));
      box.appendChild(hd);
      (c.checks || []).forEach((k) => {
        const row = el('div', 'skevo-step' + (k.pass ? ' good' : ' bad'));
        row.appendChild(el('span', 'k', k.pass ? '✓' : '✗'));
        row.appendChild(el('span', 't', k.note || ''));
        box.appendChild(row);
      });
      if (c.note) box.appendChild(el('div', 'skevo-l2', c.note));
      detailEl.appendChild(box);
    });
  }

  // ---- 7. 轨迹页 ----
  async function renderTraj(refresh) {
    if (!S.cache.traj || refresh) S.cache.traj = await api('trajectories');
    if (disposed) return;
    paintSum();
    const d = S.cache.traj;
    listEl.innerHTML = '';
    detailEl.innerHTML = '';
    if (!d || !d.ok) { listEl.appendChild(empty('读不到轨迹：' + ((d && d.err) || '未知'))); return; }
    const toReview = d.toReview || [];
    const done = d.collected || [];
    if (!toReview.length && !done.length) {
      listEl.appendChild(empty('还没有轨迹。\n采集器在每轮结束后按分入队（阈值见 技能进化/设置.json）。'));
      return;
    }
    let sel = S.sel.traj;
    toReview.forEach((t) => {
      const id = 'pending:' + t.id;
      const row = el('div', 'skevo-row' + (id === sel ? ' on' : ''));
      const l1 = el('div', 'skevo-l1');
      l1.appendChild(el('b', '', t.sessionTitle || String(t.sessionId || '').slice(0, 8)));
      l1.appendChild(chip('待复盘', 'warn'));
      if (t.score) l1.appendChild(chip('分 ' + t.score.score + '/' + (t.score.threshold || 5)));
      row.appendChild(l1);
      const l2p = (t.stats ? ('轮 ' + t.stats.turns + ' · 步 ' + t.stats.steps + ' · 工具 ' + t.stats.toolCalls + ' · 失败 ' + (t.stats.toolFailures || 0)) : '') + ((t.signals || []).length ? ' · ' + t.signals.map(signalText).join('/') : '');
      row.appendChild(el('div', 'skevo-l2', l2p));
      row.addEventListener('click', () => { S.sel.traj = id; paintPendingDetail(t, id); });
      listEl.appendChild(row);
    });
    done.forEach((t) => {
      const row = el('div', 'skevo-row' + (t.id === sel ? ' on' : ''));
      const l1 = el('div', 'skevo-l1');
      l1.appendChild(el('b', '', t.sessionTitle || String(t.sessionId || '').slice(0, 8)));
      l1.appendChild(chip('已收', 'ok'));
      if (t.outcome) l1.appendChild(chip(t.outcome === 'suggested' ? '出建议' : (t.outcome === 'nothing' ? '无建议' : t.outcome)));
      if (t.score) l1.appendChild(chip('分 ' + t.score.score + '/' + (t.score.threshold || 5)));
      row.appendChild(l1);
      row.appendChild(el('div', 'skevo-l2', (t.stats ? ('步 ' + t.stats.steps + ' · 工具 ' + t.stats.toolCalls + ' · 失败 ' + (t.stats.toolFailures || 0)) : '') + (t.reviewSummary ? ' · ' + t.reviewSummary : '')));
      row.addEventListener('click', () => { S.sel.traj = t.id; paintTrajDetail(t.id); });
      listEl.appendChild(row);
    });
    const acts = el('div', 'skevo-acts');
    if (toReview.length) {
      acts.appendChild(mkBtn('收编（' + toReview.length + '）', 'ok', () => {
        api('collect').then((r) => {
          if (r && r.ok) { toast('收编 ' + (r.collected || 0) + ' 条'); S.cache = {}; renderTraj(true); }
          else toast('没收成：' + ((r && r.err) || '未知'), true);
        });
      }));
    }
    acts.appendChild(mkBtn('派 AI 复盘', toReview.length ? 'ok' : 'ghost', () => {
      api('todo', { scene: '记忆' }).then((r) => {
        if (r && r.ok && r.todo) { toast('已把 ' + r.pending + ' 条轨迹推给记忆场景'); }
        else toast((r && r.msg) || ('没派成：' + ((r && r.err) || '未知')), true);
      });
    }));
    listEl.insertBefore(acts, listEl.firstChild);
  }

  function paintPendingDetail(t, id) {
    detailEl.innerHTML = '';
    const title = el('div', 'skevo-l1');
    title.appendChild(el('b', '', t.sessionTitle || '未命名会话'));
    title.appendChild(chip('待复盘', 'warn'));
    detailEl.appendChild(title);
    detailEl.appendChild(kv('会话', t.sessionId || ''));
    if (t.score) {
      detailEl.appendChild(h('打分（阈值 ' + (t.score.threshold || 5) + '）'));
      ['textLengthScore', 'turnScore', 'toolCallScore', 'toolDiversityScore'].forEach((k) => {
        detailEl.appendChild(kv(k, String(t.score[k] == null ? '' : t.score[k])));
      });
    }
    if ((t.signals || []).length) detailEl.appendChild(kv('信号', t.signals.map(signalText).join(' / ')));
    detailEl.appendChild(h('步骤（' + ((t.steps && t.steps.length) || 0) + '）'));
    const box = el('div', 'skevo-steps');
    (t.steps || []).forEach((st) => {
      const row = el('div', 'skevo-step' + (st.kind === 'tool' && st.ok === false ? ' bad' : ''));
      row.appendChild(el('span', 'k', st.kind === 'tool' ? (st.name || '工具') : (st.kind === 'user' ? '用户' : '助手')));
      row.appendChild(el('span', 't', st.text || st.args || ''));
      box.appendChild(row);
    });
    detailEl.appendChild(box);
    detailEl.appendChild(h('下一步'));
    const acts = el('div', 'skevo-acts');
    acts.appendChild(mkBtn('收编这条', 'ok', () => {
      api('collect').then((r) => {
        if (r && r.ok) { toast('收编 ' + (r.collected || 0) + ' 条'); S.cache = {}; renderTraj(true); }
        else toast('没收成：' + ((r && r.err) || '未知'), true);
      });
    }));
    detailEl.appendChild(acts);
    detailEl.appendChild(empty('收编只是把原始轨迹搬进台账；要出建议还要 AI 复盘（「派 AI 复盘」）。'));
  }

  async function paintTrajDetail(id) {
    detailEl.innerHTML = '';
    detailEl.appendChild(empty('读取中…'));
    const t = await api('trajectory', { id });
    if (disposed || S.tab !== 'traj' || S.sel.traj !== id) return;
    detailEl.innerHTML = '';
    if (!t || !t.id) { detailEl.appendChild(empty('读不到轨迹：' + ((t && t.err) || '未知'))); return; }
    const title = el('div', 'skevo-l1');
    title.appendChild(el('b', '', t.sessionTitle || '未命名会话'));
    title.appendChild(chip('已收', 'ok'));
    if (t.outcome) title.appendChild(chip(t.outcome));
    detailEl.appendChild(title);
    if (t.reviewSummary) detailEl.appendChild(kv('复盘结论', t.reviewSummary));
    detailEl.appendChild(kv('会话', t.sessionId || ''));
    if (t.stats) detailEl.appendChild(kv('统计', '步 ' + t.stats.steps + ' · 工具 ' + t.stats.toolCalls + ' · 失败 ' + (t.stats.toolFailures || 0) + ' · 字 ' + (t.stats.chars || 0)));
    if (t.score) detailEl.appendChild(kv('打分', t.score.score + ' / 阈值 ' + (t.score.threshold || 5)));
    if ((t.signals || []).length) detailEl.appendChild(kv('信号', t.signals.map(signalText).join(' / ')));
    detailEl.appendChild(h('步骤'));
    const box = el('div', 'skevo-steps');
    (t.steps || []).forEach((st) => {
      const row = el('div', 'skevo-step' + (st.kind === 'tool' && st.ok === false ? ' bad' : (st.kind === 'assistant' ? ' good' : '')));
      row.appendChild(el('span', 'k', st.kind === 'tool' ? (st.name || '工具') : (st.kind === 'user' ? '用户' : '助手')));
      row.appendChild(el('span', 't', st.text || st.args || ''));
      box.appendChild(row);
    });
    detailEl.appendChild(box);
    if ((t.suggestionIds || []).length) {
      detailEl.appendChild(h('产出的建议'));
      (t.suggestionIds || []).forEach((sid) => detailEl.appendChild(kv('建议', sid)));
    }
  }

  // ---- 8. 回收站 ----
  async function renderTrash(refresh) {
    if (!S.cache.trash || refresh) S.cache.trash = await api('trash');
    if (disposed) return;
    paintSum();
    const d = S.cache.trash;
    listEl.innerHTML = '';
    detailEl.innerHTML = '';
    const arr = (d && d.ok && d.entries) || [];
    if (!d || !d.ok) { listEl.appendChild(empty('读不到回收站：' + ((d && d.err) || '未知'))); return; }
    if (!arr.length) { listEl.appendChild(empty('回收站是空的。')); return; }
    let sel = S.sel.trash;
    if (!sel || !arr.some((x) => x.id === sel)) sel = arr[0].id;
    S.sel.trash = sel;
    arr.forEach((x) => {
      const row = el('div', 'skevo-row' + (x.id === sel ? ' on' : ''));
      const l1 = el('div', 'skevo-l1');
      l1.appendChild(el('b', '', x.name));
      l1.appendChild(chip(x.root));
      row.appendChild(l1);
      row.appendChild(el('div', 'skevo-l2', String(x.at || '').replace('T', ' ').slice(0, 19) + ' · ' + (x.bytes || 0) + 'B'));
      row.addEventListener('click', () => { S.sel.trash = x.id; paintTrashDetail(x); });
      listEl.appendChild(row);
    });
    const top = el('div', 'skevo-acts');
    top.appendChild(arm(mkBtn('清空回收站', 'err', () => {}), '确认全部真删（不可恢复）', () => {
      api('trash', { action: '清空' }).then((r) => {
        if (r && r.ok) { toast('已清空回收站'); S.cache = {}; renderTrash(true); }
        else toast('没清成：' + ((r && r.err) || '未知'), true);
      });
    }));
    listEl.insertBefore(top, listEl.firstChild);
    paintTrashDetail(arr.find((x) => x.id === sel) || arr[0]);
  }

  function paintTrashDetail(x) {
    detailEl.innerHTML = '';
    const title = el('div', 'skevo-l1');
    title.appendChild(el('b', '', x.name));
    title.appendChild(chip(x.root));
    detailEl.appendChild(title);
    detailEl.appendChild(kv('原位置', x.originalPath || ''));
    detailEl.appendChild(kv('删除时间', String(x.at || '').replace('T', ' ').slice(0, 19)));
    const acts = el('div', 'skevo-acts');
    acts.appendChild(mkBtn('还原', 'ok', () => {
      api('trashRestore', { id: x.id }).then((r) => {
        if (r && r.ok) { toast('已还原到 ' + r.key); S.cache = {}; renderTrash(true); }
        else toast('还原失败：' + ((r && r.err) || '未知'), true);
      });
    }));
    acts.appendChild(arm(mkBtn('真删这条', 'err', () => {}), '确认真删（不可恢复）', () => {
      api('trash', { action: '清空', id: x.id }).then((r) => {
        if (r && r.ok) { toast('已删除'); S.cache = {}; renderTrash(true); }
        else toast('没删成：' + ((r && r.err) || '未知'), true);
      });
    }));
    detailEl.appendChild(acts);
  }

  // ---- 9. 首屏 ----
  paintTabs();
  loadTab(false);
  return () => {
    disposed = true;
    closeModal();
  };
};

/* ══════════════════════════════════════════════════════════════════
   记忆 · 记忆代谢（type = "mem-decay"，现为「记忆台账」顶部抽屉的代谢页签，2026-12-04 合并；2026-11-27 立）
   为什么要有这块：代谢以前只在命令行里，界面上看不出“哪条快忘了、为什么忘、
   怎么让它别忘”。这里只做展示与三个写动作（改参数 / 想起一次 / 解冻），
   算法与状态都归 外壳\memory-metabolism.js，渲染层不自己算 R —— 面板显示什么，
   命令行就显示什么（同一份 工具\memory-metabolism.mjs 报告）。
   ══════════════════════════════════════════════════════════════════ */

renderers['mem-decay'] = (body, meta, head) => {
  body.classList.add('memdc-body');
  body.innerHTML = '';

  const A = window.app && window.app.memDecay;
  if (!A || typeof A.get !== 'function') {
    body.appendChild(el('div', 'memdc-empty', '这个宿主没有「记忆代谢」接口（preload / main 还是旧的）—— 重启一次工作台。'));
    return () => {};
  }

  const S = { d: null, sel: '', scene: '', state: '', q: '', busy: false };
  let disposed = false;

  function toast(msg, bad) {
    try { window.__tbsToast(msg, !!bad, bad ? 8000 : 2500); } catch (e) { wbWarn(e, 'memDecay.toast'); }
  }

  function selectOf(opts, cls) {
    const s = el('select', 'memdc-input' + (cls ? ' ' + cls : ''));
    opts.forEach((o) => {
      const op = el('option', '', o[1]);
      op.value = o[0];
      s.appendChild(op);
    });
    return s;
  }

  function numberOf(min, max, step) {
    const i = el('input', 'memdc-input is-num');
    i.type = 'number';
    i.min = String(min); i.max = String(max); i.step = String(step);
    return i;
  }

  function fieldOf(label, ctrl, hint) {
    const f = el('div', 'memdc-field');
    f.appendChild(el('span', 'memdc-flabel', label));
    f.appendChild(ctrl);
    if (hint) f.title = hint;
    return f;
  }

  // ---- 1. 顶栏：一句话总量 + 刷新
  const bar = el('div', 'memdc-bar');
  const sum = el('div', 'memdc-sum', '读取中…');
  const bRefresh = el('button', 'memdc-btn', '刷新');
  bRefresh.type = 'button';
  bar.appendChild(sum);
  bar.appendChild(bRefresh);

  // ---- 2. 参数（可控）：改了立刻落 外壳\data\记忆代谢.json，下一轮注入就生效
  const cfg = el('div', 'memdc-cfg');
  const fMode = selectOf([
    ['on', '生效：低于冻结线不再主动注入'],
    ['shadow', '影子：只算不拦，注入照旧'],
    ['off', '关闭：只按日期排序']
  ]);
  const fFreeze = numberOf(0.1, 0.95, 0.05);
  const fCool = numberOf(0, 1440, 5);
  const fWeight = numberOf(0, 2, 0.1);
  cfg.appendChild(fieldOf('模式', fMode, '生效 = 冻结的旧事不再进「本轮相关条目」；影子 = 只算分数不拦；关闭 = 不用代谢打分'));
  cfg.appendChild(fieldOf('冻结线 R', fFreeze, '低于它就算「忘了」：不再主动注入（搜索仍能看到，查到一次自动解冻）。0.5 约等于 45 天没想起'));
  cfg.appendChild(fieldOf('冷却 分钟', fCool, '同一条在这个时间内不重复计「想起」，防止一轮注入把 S 拉爆'));
  cfg.appendChild(fieldOf('权重', fWeight, 'R 在召回排序里占多少（其余是关键词命中）；0.6 = 命中为主、牢固度加权'));
  const bSave = el('button', 'memdc-btn is-primary', '保存');
  bSave.type = 'button';
  cfg.appendChild(bSave);

  // ---- 3. 筛选（可查）
  const frow = el('div', 'memdc-frow');
  const fScene = selectOf([['', '全部场景 / 项目']]);
  const fState = selectOf([
    ['', '全部状态'],
    ['ok', '正常'],
    ['soon', '30 天内将冻结'],
    ['frozen', '已冻结（忘了）'],
    ['exempt', '豁免（定论）']
  ]);
  const fQ = el('input', 'memdc-input memdc-q');
  fQ.type = 'text';
  fQ.placeholder = '筛标题 / 类型 / 路径';
  frow.appendChild(fScene);
  frow.appendChild(fState);
  frow.appendChild(fQ);

  const list = el('div', 'memdc-list');
  const det = el('div', 'memdc-det');

  body.appendChild(bar);
  body.appendChild(cfg);
  body.appendChild(frow);
  body.appendChild(list);
  body.appendChild(det);

  // ---- 4. 状态词与颜色：与命令行/核心同一套口径（frozen 优先于 exempt）
  function stateOf(u) {
    if (u.frozen) return 'frozen';
    if (u.exempt) return 'exempt';
    if (u.willFreeze) return 'soon';
    return 'ok';
  }
  const STATE_TEXT = { frozen: '冻结', exempt: '豁免', soon: '将冻', ok: '正常' };

  function rows() {
    const arr = (S.d && S.d.units) || [];
    const q = S.q.trim().toLowerCase();
    return arr.filter((u) => {
      if (S.scene && u.scene !== S.scene) return false;
      if (S.state && stateOf(u) !== S.state) return false;
      if (q && !((u.title + ' ' + u.kind + ' ' + u.rel).toLowerCase().includes(q))) return false;
      return true;
    });
  }

  function paintSummary() {
    const d = S.d;
    if (!d) { sum.textContent = '—'; return; }
    const c = d.counts || {};
    const mode = { on: '生效', shadow: '影子', off: '关闭' }[(d.settings || {}).mode] || '未知';
    sum.textContent = mode + ' · ' + (c.total || 0) + ' 条 · 平均 R ' + (c.avgR == null ? '—' : Number(c.avgR).toFixed(2))
      + ' · 冻结 ' + (c.frozen || 0) + ' · 30 天内将冻 ' + (c.willFreeze || 0) + ' · 豁免 ' + (c.exempt || 0)
      + ' · 显示 ' + rows().length + ' 条';
  }

  function fillScenes() {
    const keep = S.scene;
    fScene.innerHTML = '';
    fScene.appendChild(Object.assign(el('option', '', '全部场景 / 项目'), { value: '' }));
    ((S.d && S.d.counts && S.d.counts.scenes) || []).forEach((x) => {
      const op = el('option', '', x.scene + '（' + x.total + '）');
      op.value = x.scene;
      fScene.appendChild(op);
    });
    fScene.value = keep;
  }

  function fillSettings() {
    const s = (S.d && S.d.settings) || {};
    fMode.value = s.mode || 'on';
    if (s.freezeBelow != null) fFreeze.value = String(s.freezeBelow);
    if (s.cooldownMin != null) fCool.value = String(s.cooldownMin);
    if (s.weight != null) fWeight.value = String(s.weight);
  }

  // ---- 5. 一行：状态点 · 日期/类型/标题 · R 条 · 动作
  function rowOf(u) {
    const sk = stateOf(u);
    const row = el('div', 'memdc-row' + (u.id === S.sel ? ' is-sel' : ''));
    row.appendChild(el('span', 'memdc-dot is-' + sk));
    const main = el('div', 'memdc-main');
    const l1 = el('div', 'memdc-l1');
    l1.appendChild(el('span', 'memdc-date', u.date || ''));
    l1.appendChild(el('span', 'memdc-kind', '· ' + u.kind));
    l1.appendChild(el('b', 'memdc-title', u.title));
    main.appendChild(l1);
    const l2 = el('div', 'memdc-l2',
      'S ' + Number(u.S).toFixed(1) + '天 · D ' + Number(u.D).toFixed(1) + ' · 30天 R ' + (u.R30 == null ? '—' : Number(u.R30).toFixed(2))
      + ' · 想起 ' + (u.reps || 0) + ' 次' + (u.lastReview ? ' · 上次 ' + String(u.lastReview).replace('T', ' ').slice(0, 16) : ' · 还没想起过')
      + ' · ' + STATE_TEXT[sk]);
    main.appendChild(l2);
    row.appendChild(main);

    const rcell = el('div', 'memdc-rcell');
    const rb = el('div', 'memdc-rbar is-' + sk);
    const ri = el('i');
    ri.style.width = Math.max(2, Math.min(100, Math.round((Number(u.R) || 0) * 100))) + '%';
    rb.appendChild(ri);
    rcell.appendChild(rb);
    rcell.appendChild(el('div', 'memdc-rnum', Number(u.R).toFixed(2)));
    row.appendChild(rcell);

    if (!u.exempt) {
      const b = el('button', 'memdc-btn is-mini', u.frozen ? '解冻' : '想起');
      b.type = 'button';
      b.title = u.frozen ? '这条已经忘了：记一次「顺利想起」把它捞回来' : '记一次「顺利想起」：S 变长，忘得更慢';
      b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        reviewOne(u, b);
      });
      row.appendChild(b);
    } else {
      row.appendChild(el('span', 'memdc-tag', '豁免'));
    }

    row.addEventListener('click', () => { S.sel = u.id; paintList(); paintDetail(); });
    return row;
  }

  function paintList() {
    list.innerHTML = '';
    const arr = rows();
    if (!arr.length) {
      list.appendChild(el('div', 'memdc-empty', S.d ? '没有命中的条目：放宽筛选再看。' : '读取中…'));
      return;
    }
    arr.forEach((u) => list.appendChild(rowOf(u)));
    paintSummary();
  }

  function paintDetail() {
    det.innerHTML = '';
    const u = ((S.d && S.d.units) || []).filter((x) => x.id === S.sel)[0];
    if (!u) {
      det.appendChild(el('div', 'memdc-empty', '点上面任意一行，看这条的完整路径 / 多久没想起 / 三十天后还剩多少。'));
      return;
    }
    const h = el('div', 'memdc-det-h');
    h.appendChild(el('b', '', u.title));
    h.appendChild(el('span', 'memdc-tag', STATE_TEXT[stateOf(u)]));
    det.appendChild(h);
    // 项目正文带项目根（u.root）；场景条目仍显示相对场景记忆目录的路径
    det.appendChild(el('div', 'memdc-path', u.root
      ? String(u.root).replace(/\\/g, '/') + '/' + String(u.rel || '').replace(/\\/g, '/')
      : u.id.replace(/^mem:/, '').replace(/\//g, '\\')));
    det.appendChild(el('div', 'memdc-meta',
      u.date + ' · ' + u.scene + ' / ' + u.kind + ' · 已 ' + u.ageDays + ' 天没想起 · S ' + Number(u.S).toFixed(1)
      + ' 天 · D ' + Number(u.D).toFixed(1) + ' · R ' + Number(u.R).toFixed(3) + ' · 30 天后 R ' + (u.R30 == null ? '—' : Number(u.R30).toFixed(3))
      + (u.exempt ? ' · 定论豁免（不参与代谢）' : '') + (u.frozen ? ' · 低于冻结线，已不再主动注入' : '')));
    if (!u.exempt) {
      const acts = el('div', 'memdc-acts');
      const b1 = el('button', 'memdc-btn is-primary', '想起一次（S 变长）');
      b1.type = 'button';
      b1.addEventListener('click', () => reviewOne(u, b1));
      const b2 = el('button', 'memdc-btn', '费力想起（S 略变长）');
      b2.type = 'button';
      b2.addEventListener('click', () => reviewOne(u, b2, 'hard'));
      acts.appendChild(b1);
      acts.appendChild(b2);
      det.appendChild(acts);
    }
  }

  // ---- 6. 三个写动作：想起 / 保存参数；每次都重拉报告，面板数字与磁盘一致
  async function reviewOne(u, btn, rating) {
    if (S.busy) return;
    S.busy = true;
    if (btn) btn.disabled = true;
    try {
      const r = await A.review({ id: u.id, rating: rating || 'good' });
      if (disposed) return;
      if (!r || r.ok === false) { toast('没记成：' + String((r && r.err) || '看命令行跑一次'), true); return; }
      toast(r.skipped ? '冷却中：这条刚想起过，不重复计' : ((u.frozen ? '已解冻：' : '已记一次想起：') + u.title));
      await load(true);
    } catch (e) {
      wbWarn(e, 'memDecay.review');
      toast('没记成：' + ((e && e.message) || e), true);
    } finally {
      S.busy = false;
      if (btn) btn.disabled = false;
    }
  }

  async function saveCfg() {
    if (S.busy) return;
    const patch = {
      mode: String(fMode.value),
      freezeBelow: Number(fFreeze.value),
      cooldownMin: Number(fCool.value),
      weight: Number(fWeight.value)
    };
    if (!isFinite(patch.freezeBelow) || patch.freezeBelow < 0.1 || patch.freezeBelow > 0.95) { toast('冻结线要在 0.1 ~ 0.95 之间', true); return; }
    if (!isFinite(patch.cooldownMin) || patch.cooldownMin < 0 || patch.cooldownMin > 1440) { toast('冷却要在 0 ~ 1440 分钟之间', true); return; }
    if (!isFinite(patch.weight) || patch.weight < 0 || patch.weight > 2) { toast('权重要在 0 ~ 2 之间', true); return; }
    S.busy = true;
    bSave.disabled = true;
    try {
      const r = await A.set(patch);
      if (disposed) return;
      if (!r || r.ok === false) { toast('没保存：' + String((r && r.err) || '未知'), true); return; }
      toast('已保存：下一轮注入就按新参数算');
      await load(true);
    } catch (e) {
      wbWarn(e, 'memDecay.set');
      toast('没保存：' + ((e && e.message) || e), true);
    } finally {
      S.busy = false;
      bSave.disabled = false;
    }
  }

  // ---- 7. 拉数据：保持筛选与选中，刷新不把用户看的东西弄丢
  async function load(autoSelect) {
    if (disposed) return;
    bRefresh.disabled = true;
    if (!S.d) { sum.textContent = '读取中…'; }
    try {
      const d = await A.get({});
      if (disposed) return;
      if (!d || d.ok === false) {
        S.d = null;
        list.innerHTML = '';
        list.appendChild(el('div', 'memdc-empty', '读报告失败：' + String((d && d.err) || '不知道原因')));
        sum.textContent = '读报告失败';
        return;
      }
      S.d = d;
      fillScenes();
      if (!S.busy) fillSettings();
      const all = d.units || [];
      if (S.sel && !all.some((x) => x.id === S.sel)) S.sel = '';
      paintList();
      if (!S.sel && autoSelect !== false && all.length) {
        const first = all.filter((x) => stateOf(x) === 'frozen')[0] || all[0];
        S.sel = first.id;
        paintList();
      }
      paintDetail();
    } catch (e) {
      wbWarn(e, 'memDecay.load');
      if (disposed) return;
      list.innerHTML = '';
      list.appendChild(el('div', 'memdc-empty', '读报告失败：' + ((e && e.message) || e)));
      sum.textContent = '读报告失败';
    } finally {
      bRefresh.disabled = false;
    }
  }

  bRefresh.addEventListener('click', () => load(true));
  bSave.addEventListener('click', saveCfg);
  fScene.addEventListener('change', () => { S.scene = fScene.value; paintList(); holdSel(); });
  fState.addEventListener('change', () => { S.state = fState.value; paintList(); holdSel(); });
  fQ.addEventListener('input', () => { S.q = fQ.value; paintList(); });

  // 筛选一变，选中项可能不在列表里 —— 清掉详情，别让下面显示上面看不到的条目
  function holdSel() {
    if (S.sel && !rows().some((x) => x.id === S.sel)) { S.sel = ''; paintDetail(); }
  }

  paintDetail();
  load(true);

  return () => { disposed = true; };
};

/* ══════════════════════════════════════════════════════════════════
   记忆 · 记忆条目（type = "mem-entries"，现为「记忆台账」顶部抽屉的条目页签，2026-12-04 合并；2026-11-30 立）
   为什么要有这块：分条记忆（决策/坑/通知，人格场景另有 记忆/对话）一直只能靠命令行 写/整理 维护，
   界面只有只读的神经元图。这里补「人工纠错 / 软删 / 回收站」——
   按用户偏好「记忆自动采集、人工只做纠错」，不提供手工新增。
   写操作全部走 工具\scene-memory.mjs（条目/读条目/改/软删/回收站/恢复/清空回收站），
   渲染层不自己动文件；软删进 回收站\，可恢复，清空才永久删除（两步确认）。
   ══════════════════════════════════════════════════════════════════ */

renderers['mem-entries'] = (body, meta, head) => {
  body.classList.add('mement-body');
  body.innerHTML = '';

  const A = window.app && window.app.memEntries;
  if (!A || typeof A.list !== 'function') {
    body.appendChild(el('div', 'mement-empty', '这个宿主没有「记忆条目」接口（preload / main 还是旧的）—— 重启一次工作台。'));
    return () => {};
  }

  let disposed = false;
  let scenes = [];
  let curScene = '';
  let mode = 'entries';
  let items = [];
  let detail = null;
  let editing = null;
  let deleting = null;
  let purging = false;

  // 布局选「左场景 / 右内容」而不是一级级点进去：台账本来就是「按场景分堆」的，
  // 左边一列始终摆着全部堆、右边直接铺开内容。不做总览页、不写说明文字，打开即见条目。
  // 类目只做一排页签（含计数），不再同时分组——同一个维度用两套控件等于让用户猜哪个才算数。
  let query = '';
  let kind = 'all';
  let trashCount = 0;
  let kindCounts = {};
  let limit = 0;
  const PAGE = 60;
  const KINDS = ['决策', '坑', '通知', '记忆'];

  function toast(msg, bad) { try { window.__tbsToast(msg, !!bad, bad ? 8000 : 2500); } catch (e) { wbWarn(e, 'memEntries.toast'); } }

  const split = el('div', 'mement-split');
  const nav = el('aside', 'mement-nav');
  const pane = el('section', 'mement-pane');
  const bar = el('div', 'mement-pane-bar');
  const tabs = el('div', 'mement-tabs');
  tabs.setAttribute('role', 'tablist');
  const search = el('input', 'mement-search');
  search.type = 'search';
  search.placeholder = '搜标题';
  search.setAttribute('aria-label', '搜索记忆条目');
  const content = el('div', 'mement-content');
  bar.appendChild(tabs);
  bar.appendChild(search);
  pane.appendChild(bar);
  pane.appendChild(content);
  split.appendChild(nav);
  split.appendChild(pane);
  body.appendChild(split);

  // 1. 左列：场景 / 项目各一段，行内给条数；选中的那行高亮（内容区跟着换）
  function paintNav() {
    nav.innerHTML = '';
    if (!scenes.length) {
      nav.appendChild(el('div', 'mement-nav-empty', '没有可管理的场景'));
      return;
    }
    const mkGroup = (label, arr) => {
      if (!arr.length) return;
      const sec = el('div', 'mement-nav-sec');
      sec.appendChild(el('div', 'mement-nav-title', label));
      arr.slice().sort((a, b) => (Number(b.entries) || 0) - (Number(a.entries) || 0) || String(a.name).localeCompare(String(b.name)))
        .forEach((s) => {
          const b = el('button', 'mement-nav-item' + (s.name === curScene ? ' is-on' : ''));
          b.type = 'button';
          b.title = s.name;
          b.appendChild(el('span', 'mement-nav-name', String(s.name).replace(/^项目·/, '')));
          b.appendChild(el('span', 'mement-nav-n', String(Number(s.entries) || 0)));
          b.addEventListener('click', () => selectScene(s.name));
          sec.appendChild(b);
        });
      nav.appendChild(sec);
    };
    mkGroup('场景记忆', scenes.filter((s) => !/^项目·/.test(s.name)));
    mkGroup('项目记忆', scenes.filter((s) => /^项目·/.test(s.name)));
    const foot = el('div', 'mement-nav-foot');
    const bR = el('button', 'memrv-btn', '刷新');
    bR.type = 'button';
    bR.addEventListener('click', () => { if (curScene) load(); else loadScenes(); });
    foot.appendChild(bR);
    nav.appendChild(foot);
  }

  // 2. 顶栏页签：全部 / 各类目 / 回收站，计数只按当前场景算
  function paintTabs() {
    const counts = kindCounts;
    const kinds = Object.keys(counts).filter((k) => counts[k] > 0);
    kinds.sort((a, b) => (counts[b] - counts[a]) || ((KINDS.indexOf(a) < 0 ? 99 : KINDS.indexOf(a)) - (KINDS.indexOf(b) < 0 ? 99 : KINDS.indexOf(b))));
    if (kind !== 'all' && kinds.indexOf(kind) < 0) kind = 'all';
    tabs.innerHTML = '';
    const mk = (key, label, n, isTrash) => {
      const b = el('button', 'mement-tab' + (isTrash ? ' mement-tab-trash' : ''));
      b.type = 'button';
      b.setAttribute('role', 'tab');
      const on = isTrash ? mode === 'trash' : (mode === 'entries' && kind === key);
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.appendChild(el('span', '', label));
      if (n) b.appendChild(el('span', 'mement-tab-n', String(n)));
      b.addEventListener('click', () => {
        if (isTrash) { setMode('trash'); return; }
        const needLoad = mode === 'trash';
        mode = 'entries';
        kind = key;
        limit = PAGE;
        detail = null; editing = null; deleting = null; purging = false;
        if (needLoad) load(); else render();
      });
      tabs.appendChild(b);
    };
    mk('all', '全部', totalEntries(), false);
    kinds.forEach((k) => mk(k, k, counts[k], false));
    mk('trash', '回收站', trashCount, true);
  }

  function totalEntries() {
    return Object.keys(kindCounts).reduce((n, k) => n + kindCounts[k], 0);
  }

  function selectScene(name) {
    if (!name || name === curScene) return;
    curScene = name;
    query = '';
    search.value = '';
    kind = 'all';
    mode = 'entries';
    limit = PAGE;
    detail = null; editing = null; deleting = null; purging = false;
    items = [];
    trashCount = 0;
    kindCounts = {};
    paintNav();
    load();
  }

  function setMode(m) {
    if (mode === m) return;
    mode = m;
    query = '';
    search.value = '';
    kind = 'all';
    limit = PAGE;
    detail = null; editing = null; deleting = null; purging = false;
    load();
  }

  function recount() {
    const c = {};
    items.forEach((it) => { c[it.kind] = (c[it.kind] || 0) + 1; });
    kindCounts = c;
  }

  async function load() {
    if (disposed) return;
    if (!curScene) { items = []; render(); return; }
    let r = null;
    try {
      r = mode === 'trash' ? await A.trash({ scene: curScene }) : await A.list({ scene: curScene });
    } catch (e) { r = null; }
    if (disposed) return;
    items = (r && r.ok && Array.isArray(r.items)) ? r.items : [];
    trashCount = (r && r.trash) || 0;
    if (mode === 'entries') recount();
    render();
  }

  async function loadScenes() {
    let r = null;
    try { r = await A.scenes(); } catch (e) { r = null; }
    if (disposed) return;
    scenes = ((r && r.ok && r.scenes) || []).filter((s) => s && s.id);
    // 默认落在条数最多的场景：打开就能看见内容，不用先做一次选择
    if (!curScene || !scenes.some((s) => s.name === curScene)) {
      const best = scenes.slice().sort((a, b) => (Number(b.entries) || 0) - (Number(a.entries) || 0))[0];
      curScene = best ? best.name : '';
    }
    paintNav();
    if (curScene) load(); else render();
  }

  function render() {
    paintNav();
    paintTabs();
    const hasScene = !!curScene;
    search.hidden = !hasScene || mode === 'trash' || !!detail || !!editing || !!deleting || purging;
    content.innerHTML = '';
    if (!hasScene) {
      content.appendChild(el('div', 'mement-empty', '没有找到任何带场景 json 的记忆目录。'));
      return;
    }
    if (detail) { renderDetail(); return; }
    if (editing) { renderEdit(); return; }
    if (deleting) { renderDelete(); return; }
    if (purging && mode === 'trash') { renderPurge(); return; }
    renderList();
  }

  function renderList() {
    const st = content.scrollTop;
    content.innerHTML = '';
    if (mode === 'trash') {
      if (!items.length) {
        content.appendChild(el('div', 'mement-empty', '回收站是空的：软删的条目先到这儿，可恢复；清空才永久删除。'));
        return;
      }
      const l = el('div', 'mement-list');
      items.forEach((it) => l.appendChild(trashRow(it)));
      content.appendChild(l);
      content.scrollTop = st;
      return;
    }
    const q = query.trim().toLowerCase();
    const filtered = items.filter((it) => {
      if (kind !== 'all' && it.kind !== kind) return false;
      if (!q) return true;
      return String((it.title || '') + ' ' + (it.rel || '')).toLowerCase().indexOf(q) >= 0;
    }).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(a.title || '').localeCompare(String(b.title || '')));
    if (!filtered.length) {
      const isProj = /^项目·/.test(curScene);
      content.appendChild(el('div', 'mement-empty', items.length
        ? '没有匹配的条目：清掉搜索，或切回「全部」。'
        : (isProj
          ? '这个项目没有 memory 正文条目（新增走自动流水线 + memory.mjs 写）。'
          : '这个场景没有可纠错的条目（业务场景看 决策 / 坑 / 通知；人格场景还看 记忆 / 对话）。')));
      return;
    }
    if (!limit) limit = PAGE;
    const shown = filtered.slice(0, limit);
    const l = el('div', 'mement-list');
    shown.forEach((it) => l.appendChild(entryRow(it)));
    if (filtered.length > shown.length) {
      const more = el('button', 'mement-more', '还有 ' + (filtered.length - shown.length) + ' 条 · 继续显示');
      more.type = 'button';
      more.addEventListener('click', () => { limit += PAGE; renderList(); });
      l.appendChild(more);
    }
    content.appendChild(l);
    content.scrollTop = st;
  }

  function entryRow(it) {
    const row = el('div', 'mement-row');
    const main = el('div', 'mement-main');
    const l1 = el('div', 'mement-l1');
    l1.appendChild(el('span', 'mement-kind', it.kind));
    l1.appendChild(el('b', 'mement-title', it.title));
    main.appendChild(l1);
    const mark = it.kind === '记忆'
      ? (it.confidence === 'fact' ? ' · 事实' : it.confidence === 'guess' ? ' · 推测' : it.confidence === 'state' ? ' · 状态' : ' · 未标')
        + (it.expires ? ' · 至 ' + it.expires : '')
      : '';
    main.appendChild(el('div', 'mement-l2', (it.date || '') + (it.points ? ' · ' + it.points + ' 点' : '') + ' · ' + it.size + ' B' + mark));
    row.appendChild(main);
    const acts = el('div', 'mement-acts');
    const bView = el('button', 'memrv-btn memrv-ghost', '查看');
    bView.type = 'button';
    bView.addEventListener('click', () => openDetail(it));
    const bEdit = el('button', 'memrv-btn memrv-restore', '纠错');
    bEdit.type = 'button';
    bEdit.addEventListener('click', () => openEdit(it));
    const bDel = el('button', 'memrv-btn memrv-keep', '软删');
    bDel.type = 'button';
    bDel.addEventListener('click', () => { deleting = { rel: it.rel, title: it.title }; render(); });
    acts.appendChild(bView); acts.appendChild(bEdit); acts.appendChild(bDel);
    row.appendChild(acts);
    return row;
  }

  function trashRow(it) {
    const row = el('div', 'mement-row');
    const main = el('div', 'mement-main');
    const l1 = el('div', 'mement-l1');
    l1.appendChild(el('span', 'mement-kind', it.kind));
    l1.appendChild(el('b', 'mement-title', it.rel));
    main.appendChild(l1);
    main.appendChild(el('div', 'mement-l2', (it.at || '') + (it.reason ? ' · ' + it.reason : '')));
    row.appendChild(main);
    const acts = el('div', 'mement-acts');
    const bRestore = el('button', 'memrv-btn memrv-restore', '恢复');
    bRestore.type = 'button';
    bRestore.addEventListener('click', () => doRestore(it.rel));
    acts.appendChild(bRestore);
    row.appendChild(acts);
    return row;
  }

  function bodyOfText(text) {
    let t = String(text || '').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
    t = t.replace(/^\s*#\s+[^\r\n]*\r?\n/, '');
    return t.trim();
  }

  async function openDetail(it) {
    let r = null;
    try { r = await A.read({ scene: curScene, rel: it.rel }); } catch (e) { r = null; }
    if (!r || !r.ok) { toast('读条目没成：' + ((r && r.err) || '未知'), true); return; }
    detail = { rel: it.rel, title: r.title, text: r.text };
    render();
  }

  function renderDetail() {
    const box = el('div', 'mement-detail');
    const top = el('div', 'mement-detail-head');
    const bBack = el('button', 'memrv-btn', '← 返回');
    bBack.type = 'button';
    bBack.addEventListener('click', () => { detail = null; render(); });
    top.appendChild(bBack);
    top.appendChild(el('b', 'mement-detail-title', detail.title));
    box.appendChild(top);
    const pre = el('pre', 'mement-pre');
    pre.textContent = detail.text;
    box.appendChild(pre);
    content.appendChild(box);
  }

  async function openEdit(it) {
    let r = null;
    try { r = await A.read({ scene: curScene, rel: it.rel }); } catch (e) { r = null; }
    if (!r || !r.ok) { toast('读条目没成：' + ((r && r.err) || '未知'), true); return; }
    const fm = (String(r.text || '').match(/^---\r?\n([\s\S]*?)\r?\n---/) || [])[1] || '';
    // 没写 confidence 的老条目按「推测」显示：没标就不算已确认（2026-12-03，指南口径）
    const conf = (fm.match(/^confidence:\s*(\w+)/m) || [])[1] || 'guess';
    const exp = (fm.match(/^expires:\s*(\d{4}-\d{2}-\d{2})/m) || [])[1] || '';
    // evidence 可能是单行，也可能是 YAML 数组块（项目决策 / 坑常见）：两种都读，别把「已有出处」显示成空
    let ev = (fm.match(/^evidence:\s*(\S[^\r\n]*)$/m) || [])[1] || '';
    if (!ev) {
      const blk = (fm.match(/^evidence:\r?\n((?:[ \t]*-[^\r\n]*\r?\n?)+)/m) || [])[1] || '';
      ev = blk.split(/\r?\n/).map((s) => s.replace(/^[ \t]*-[ \t]*/, '').trim()).filter(Boolean).join(' ');
    }
    editing = { rel: it.rel, kind: it.kind, title: r.title, body: bodyOfText(r.text), confidence: conf || 'guess', expires: exp, evidence: ev.trim() };
    render();
  }

  function renderEdit() {
    const box = el('div', 'mement-form');
    box.appendChild(el('div', 'mement-form-head', '纠错 · ' + editing.rel + '（保存后原文件留 .bak）'));
    const f1 = el('div', 'mement-field');
    f1.appendChild(el('span', 'mement-flabel', '标题'));
    const iTitle = el('input', 'mement-input');
    iTitle.value = editing.title || '';
    iTitle.maxLength = 120;
    f1.appendChild(iTitle);
    box.appendChild(f1);

    let iConf = null;
    let iExp = null;
    let iEv = null;
    if (editing.kind === '记忆') {
      const f3 = el('div', 'mement-field');
      f3.appendChild(el('span', 'mement-flabel', '性质（事实 / 状态 / 推测）'));
      iConf = el('select', 'mement-input');
      [['fact', '事实'], ['state', '状态'], ['guess', '推测']].forEach((x) => {
        const op = el('option', '', x[1]);
        op.value = x[0];
        iConf.appendChild(op);
      });
      iConf.value = editing.confidence || 'guess';
      f3.appendChild(iConf);
      box.appendChild(f3);

      const f5 = el('div', 'mement-field');
      f5.appendChild(el('span', 'mement-flabel', '出处（标「事实」必须填：原话 / 文件::片段；不填会按「推测」落盘）'));
      iEv = el('input', 'mement-input');
      iEv.value = editing.evidence || '';
      iEv.maxLength = 300;
      iEv.placeholder = '例：用户原话「以后别开浏览器测了」';
      f5.appendChild(iEv);
      box.appendChild(f5);

      const f4 = el('div', 'mement-field');
      f4.appendChild(el('span', 'mement-flabel', '过期（状态留空 = 30 天后自动过期；其他性质留空 = 不过期）'));
      iExp = el('input', 'mement-input');
      iExp.type = 'date';
      iExp.value = editing.expires || '';
      f4.appendChild(iExp);
      box.appendChild(f4);
    }

    const f2 = el('div', 'mement-field');
    f2.appendChild(el('span', 'mement-flabel', '正文'));
    const ta = el('textarea', 'mement-input mement-ta');
    ta.rows = 10;
    ta.value = editing.body || '';
    f2.appendChild(ta);
    box.appendChild(f2);
    const acts = el('div', 'mement-form-acts');
    const bSave = el('button', 'memrv-btn memrv-restore', '保存');
    bSave.type = 'button';
    bSave.addEventListener('click', () => doSave(iTitle, ta, iConf, iExp, iEv, bSave));
    const bCancel = el('button', 'memrv-btn', '取消');
    bCancel.type = 'button';
    bCancel.addEventListener('click', () => { editing = null; render(); });
    acts.appendChild(bSave); acts.appendChild(bCancel);
    box.appendChild(acts);
    content.appendChild(box);
  }

  async function doSave(iTitle, ta, iConf, iExp, iEv, btn) {
    const title = (iTitle.value || '').trim();
    const bodyText = ta.value || '';
    const conf = iConf ? String(iConf.value || '') : '';
    const exp = iExp ? String(iExp.value || '').trim() : '';
    const ev = iEv ? String(iEv.value || '').trim() : '';
    const expArg = exp || (editing.expires ? '无' : '');
    if (!title) { toast('标题不能为空', true); return; }
    if (!bodyText.trim()) { toast('正文不能为空', true); return; }
    if (conf === 'fact' && !ev && !editing.evidence) { toast('标「事实」要给出处：先在下面「出处」里补原话 / 文件::片段', true); return; }
    if (title === editing.title && bodyText === editing.body && (!conf || conf === editing.confidence) && expArg === (editing.expires || '') && ev === (editing.evidence || '')) { toast('没改任何内容'); return; }
    btn.disabled = true;
    let r = null;
    try { r = await A.save({ scene: curScene, rel: editing.rel, title: title, body: bodyText, confidence: conf, expires: expArg, evidence: ev }); } catch (e) { r = null; }
    btn.disabled = false;
    if (r && r.ok) { toast('已保存' + (r.renamed ? '（标题改了，文件名已跟着改）' : '')); editing = null; load(); }
    else { toast('保存没成：' + ((r && r.err) || '未知'), true); }
  }

  function renderDelete() {
    const box = el('div', 'mement-form');
    box.appendChild(el('div', 'mement-form-head', '软删 · ' + deleting.title + '（进回收站，可恢复）'));
    const f = el('div', 'mement-field');
    f.appendChild(el('span', 'mement-flabel', '原因（可选）'));
    const iReason = el('input', 'mement-input');
    iReason.placeholder = '为什么删这条';
    iReason.maxLength = 200;
    f.appendChild(iReason);
    box.appendChild(f);
    const acts = el('div', 'mement-form-acts');
    const bOk = el('button', 'memrv-btn memrv-keep', '确认进回收站');
    bOk.type = 'button';
    bOk.addEventListener('click', () => doRemove(iReason.value, bOk));
    const bCancel = el('button', 'memrv-btn', '取消');
    bCancel.type = 'button';
    bCancel.addEventListener('click', () => { deleting = null; render(); });
    acts.appendChild(bOk); acts.appendChild(bCancel);
    box.appendChild(acts);
    content.appendChild(box);
  }

  async function doRemove(reason, btn) {
    btn.disabled = true;
    let r = null;
    try { r = await A.remove({ scene: curScene, rel: deleting.rel, reason: reason }); } catch (e) { r = null; }
    btn.disabled = false;
    if (r && r.ok) { toast('已软删进回收站'); deleting = null; load(); }
    else { toast('软删没成：' + ((r && r.err) || '未知'), true); }
  }

  function renderPurge() {
    const box = el('div', 'mement-form');
    box.appendChild(el('div', 'mement-form-head', '清空回收站 · 会永久删除，不可恢复'));
    const acts = el('div', 'mement-form-acts');
    const bOk = el('button', 'memrv-btn memrv-keep', '确认永久删除');
    bOk.type = 'button';
    bOk.addEventListener('click', () => doPurge(bOk));
    const bCancel = el('button', 'memrv-btn', '取消');
    bCancel.type = 'button';
    bCancel.addEventListener('click', () => { purging = false; render(); });
    acts.appendChild(bOk); acts.appendChild(bCancel);
    box.appendChild(acts);
    content.appendChild(box);
  }

  async function doPurge(btn) {
    btn.disabled = true;
    let r = null;
    try { r = await A.purge({ scene: curScene }); } catch (e) { r = null; }
    btn.disabled = false;
    if (r && r.ok) { toast('已清空回收站'); purging = false; load(); }
    else { toast('清空没成：' + ((r && r.err) || '未知'), true); }
  }

  async function doRestore(rel) {
    let r = null;
    try { r = await A.restore({ scene: curScene, rel: rel }); } catch (e) { r = null; }
    if (r && r.ok) { toast('已恢复'); load(); }
    else { toast('恢复没成：' + ((r && r.err) || '未知'), true); }
  }

  search.addEventListener('input', () => { query = search.value; limit = PAGE; renderList(); });

  loadScenes();
  return () => { disposed = true; };
};

/* ══════════════════════════════════════════════════════════════════
   记忆 · 记忆台账（type = "mem-ledger"，顶部抽屉，2026-12-04）
   为什么合并：记忆条目与记忆代谢本来是两块右侧抽屉、两个入口，干的却是同一件
   「看 / 改分条记忆」的事，宿主原话「分成两个抽屉有点多余」。
   这里不重写两套业务：壳子只管页签与切换，两个页签各自懒加载原渲染器
   （mem-entries / mem-decay），数据、写操作、清理逻辑仍归各自渲染器。
   ══════════════════════════════════════════════════════════════════ */

renderers['mem-ledger'] = (body, meta, head) => {
  body.classList.add('memledge-body');
  body.innerHTML = '';

  const tabs = el('div', 'memledge-tabs');
  tabs.setAttribute('role', 'tablist');
  const bEntries = el('button', 'memledge-tab is-on', '记忆条目');
  const bDecay = el('button', 'memledge-tab', '记忆代谢');
  bEntries.type = 'button';
  bDecay.type = 'button';
  bEntries.setAttribute('role', 'tab');
  bDecay.setAttribute('role', 'tab');
  bEntries.setAttribute('aria-selected', 'true');
  bDecay.setAttribute('aria-selected', 'false');
  tabs.appendChild(bEntries);
  tabs.appendChild(bDecay);

  const paneEntries = el('div', 'memledge-pane');
  const paneDecay = el('div', 'memledge-pane is-off');
  body.appendChild(tabs);
  body.appendChild(paneEntries);
  body.appendChild(paneDecay);

  const cleanups = [];
  let entriesReady = false;
  let decayReady = false;
  let active = 'entries';
  let disposed = false;

  // 1. 懒加载：默认页签先挂；另一页首次点开才渲染（不白等两次数据加载）
  function mountEntries() {
    if (entriesReady || disposed) return;
    entriesReady = true;
    try {
      const c = renderers['mem-entries'](paneEntries, meta, head);
      if (typeof c === 'function') cleanups.push(c);
    } catch (e) {
      wbWarn(e, 'memLedger.entries');
      paneEntries.appendChild(el('div', 'memledge-error', '「记忆条目」页签渲染失败：' + ((e && e.message) || e)));
    }
  }
  function mountDecay() {
    if (decayReady || disposed) return;
    decayReady = true;
    try {
      const c = renderers['mem-decay'](paneDecay, meta, head);
      if (typeof c === 'function') cleanups.push(c);
    } catch (e) {
      wbWarn(e, 'memLedger.decay');
      paneDecay.appendChild(el('div', 'memledge-error', '「记忆代谢」页签渲染失败：' + ((e && e.message) || e)));
    }
  }

  // 2. 切页签：只切显示，不销毁另一半（切回来数据与滚动位置还在）
  function show(which) {
    if (which === active) return;
    active = which;
    const onEntries = which === 'entries';
    bEntries.classList.toggle('is-on', onEntries);
    bDecay.classList.toggle('is-on', !onEntries);
    bEntries.setAttribute('aria-selected', onEntries ? 'true' : 'false');
    bDecay.setAttribute('aria-selected', onEntries ? 'false' : 'true');
    paneEntries.classList.toggle('is-off', !onEntries);
    paneDecay.classList.toggle('is-off', onEntries);
    if (onEntries) mountEntries(); else mountDecay();
  }
  bEntries.addEventListener('click', () => show('entries'));
  bDecay.addEventListener('click', () => show('decay'));

  mountEntries();
  return () => {
    disposed = true;
    cleanups.forEach((f) => { try { f(); } catch (e) { wbWarn(e, 'memLedger.cleanup'); } });
  };
};
