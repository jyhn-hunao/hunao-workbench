// 渲染分区 · memory-ledger（2026-12-07 · 超线拆分）
//
// 本组面板：mem-decay · mem-entries · mem-ledger
// 从 renderers-memory.js 按面板边界整段切出：只为把单文件压到 1500 行红线以内，块内实现一行未改。
//
// ⚠ 本文件**不声明** var renderers = {}（那是 renderers.js 的活），只往上面挂 type；
// ⚠ 顶层声明一律 function，不用 const/let —— ⟳ 会带时间戳重复加载本文件，重复声明会直接报错；
// ⚠ 加载顺序：renderers.js 在前（建对象 + 共享 helper），本文件在后（挂 type）。
//
/* global el, renderers, wbWarn */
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
