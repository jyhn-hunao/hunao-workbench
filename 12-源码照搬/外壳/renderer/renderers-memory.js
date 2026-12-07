// 渲染分区 · memory（2026-12-07 · 超线拆分）
//
// 本组面板：mem-review · skills-board
// 从 renderers-memory.js 按面板边界整段切出：只为把单文件压到 1500 行红线以内，块内实现一行未改。
//
// ⚠ 本文件**不声明** var renderers = {}（那是 renderers.js 的活），只往上面挂 type；
// ⚠ 顶层声明一律 function，不用 const/let —— ⟳ 会带时间戳重复加载本文件，重复声明会直接报错；
// ⚠ 加载顺序：renderers.js 在前（建对象 + 共享 helper），本文件在后（挂 type）。
//
// 2026-12-07：mem-inject（1436 行）与 mem-decay / mem-entries / mem-ledger（913 行）已按面板边界拆到
//   renderers-memory-inject.js 与 renderers-memory-ledger.js；改对应面板去那两个文件。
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
