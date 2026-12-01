// 渲染分区 · feature（从 renderers.js 拆出 · 2026-11-27 · M2）
//
// 本组面板：feature-board · feature-config · rail · search · feature-find · feature-recent
// 为什么按领域一个文件：renderers.js 已 2.9 万行，改一个面板就是一整文件 diff；
//   同领域的面板一起改、一起 review、一起回滚，比一个类型一个碎文件好找。
//
// ⚠ 本文件**不声明** var renderers = {}（那是 renderers.js 的活），只往上面挂 type；
// ⚠ 顶层声明一律 function，不用 const/let —— ⟳ 会带时间戳重复加载本文件，重复声明会直接报错；
// ⚠ 加载顺序：renderers.js 在前（建对象 + 共享 helper），本文件在后（挂 type）。
//
/* global el, renderers, wbWarn */
renderers['feature-board'] = (body, meta, head) => {
  const A = window.app && window.app.feature;
  body.classList.add('fb-body');
  if (!A || typeof A.list !== 'function') {
    body.appendChild(el('div', 'ft-empty', '这个宿主没有功能台（preload 还是旧的）—— 重启一次工作台。'));
    return () => {};
  }

  const GROUP = (meta && meta.group) || 'all';
  const state = { q: '', group: GROUP === 'all' ? 'all' : GROUP, sel: '', open: '', form: {} };
  const statusOf = {};
  const runs = {};                                   // fid -> { aid, label, state:'running'|'done', t0, res }
  let desk = null;
  let cfg = { ui: {}, params: {}, last: {} };
  let disposed = false, loadSeq = 0, statusAt = 0;
  let note = null, chipsBox = null, listBox = null, detailBox = null, symBox = null;

  // 0. 刷新后还停在上次看的那一项（找不到就退回第一条「日常」）
  try { state.sel = sessionStorage.getItem('fb.sel') || ''; } catch (e) { state.sel = ''; }

  function agoStr(sec) {
    if (!sec) return '';
    const d = Math.max(0, Math.floor(Date.now() / 1000) - (Number(sec) || 0));
    if (d < 60) return '刚刚';
    if (d < 3600) return Math.floor(d / 60) + ' 分钟前';
    if (d < 86400) return Math.floor(d / 3600) + ' 小时前';
    return Math.floor(d / 86400) + ' 天前';
  }
  function tstr(sec) {
    try { return new Date(sec * 1000).toLocaleString('zh-CN', { hour12: false }); } catch (e) { return String(sec || ''); }
  }
  function say(m, bad, ms) { if (window.__tbsToast) window.__tbsToast(m, bad, ms); }
  function featureOf(id) {
    const gs = (desk && desk.groups) || [];
    for (let i = 0; i < gs.length; i++) {
      const fs = gs[i].features || [];
      for (let j = 0; j < fs.length; j++) if (fs[j].id === id) return fs[j];
    }
    return null;
  }
  function groupOf(id) {
    const gs = (desk && desk.groups) || [];
    for (let i = 0; i < gs.length; i++) if ((gs[i].features || []).some((f) => f.id === id)) return gs[i];
    return null;
  }
  function remember(id) {
    state.sel = id;
    try { sessionStorage.setItem('fb.sel', id); } catch (e) { if (e && e.message) console.warn('[功能台] 选中项没记住', e.message); }
  }

  // 1. 头部：条数 + 开关状态时间 + 手动刷新
  if (head) {
    head.classList.add('file-head');
    const acts = el('div', 'file-head-acts');
    note = el('span', 'fb-note', '读取中…');
    const rl = el('button', 'file-refresh', '↻');
    rl.title = '重新读功能清单与开关状态（只读）';
    rl.addEventListener('click', (ev) => { ev.stopPropagation(); load(); });
    acts.appendChild(note);
    acts.appendChild(rl);
    head.appendChild(acts);
  }

  // 2. 骨架：左目录 / 右详情（两块各自滚动，目录永远看得见）
  const wrap = el('div', 'fb-wrap');
  const side = el('div', 'fb-side');
  const sideTop = el('div', 'fb-side-top');
  const search = el('input', 'fb-search');
  search.type = 'search';
  search.placeholder = '搜功能 / 用途 / 脚本 / 按钮…';
  search.addEventListener('input', () => { state.q = String(search.value || '').trim(); paintList(); });
  sideTop.appendChild(search);
  chipsBox = el('div', 'fb-chips');
  sideTop.appendChild(chipsBox);
  side.appendChild(sideTop);
  listBox = el('div', 'fb-list');
  side.appendChild(listBox);
  symBox = el('div', 'fb-sym');
  side.appendChild(symBox);
  const main = el('div', 'fb-main');
  detailBox = el('div', 'fb-detail');
  main.appendChild(detailBox);
  wrap.appendChild(side);
  wrap.appendChild(main);
  body.appendChild(wrap);

  // 3. 左栏 · 分组 chips：组名 + 项数，点一下只留这组（再点「全部」回来）
  function paintChips() {
    chipsBox.innerHTML = '';
    const gs = (desk && desk.groups) || [];
    const total = gs.reduce((a, g) => a + (g.features || []).length, 0);
    function chip(id, text, n) {
      const b = el('button', 'fb-chip' + (state.group === id ? ' on' : ''), text + ' ' + n);
      b.type = 'button';
      b.addEventListener('click', () => { state.group = id; paintChips(); paintList(); });
      chipsBox.appendChild(b);
    }
    if (GROUP === 'all') chip('all', '全部', total);
    gs.filter((g) => GROUP === 'all' || g.id === GROUP).forEach((g) => chip(g.id, g.title, (g.features || []).length));
  }

  // 4. 左栏 · 功能条目：状态点 / 名称 / 组 / 频次 / 上次结果
  function itemOf(f, g) {
    const row = el('div', 'fb-item' + (state.sel === f.id ? ' sel' : ''));
    row.title = f.plain || f.name;
    const dot = el('span', 'fb-dot ' + (f.ok ? 'ok' : 'err'), '●');
    row.appendChild(dot);
    const mid = el('div', 'fb-it-mid');
    mid.appendChild(el('div', 'fb-it-name', f.name));
    const m = el('div', 'fb-it-meta');
    if (state.group === 'all' && g) m.appendChild(el('span', 'fb-it-g', g.title));
    if (f.freq === 'daily') m.appendChild(el('span', 'fb-it-tag daily', '日常'));
    if (f.freq === 'rare') m.appendChild(el('span', 'fb-it-tag', '低频'));
    if (!f.ok) m.appendChild(el('span', 'fb-it-tag err', '脚本不在'));
    const last = cfg.last && cfg.last[f.id];
    if (last) m.appendChild(el('span', 'fb-it-last ' + (last.ok ? 'ok' : 'err'), (last.ok ? '上次 ✓ ' : '上次 ✗ ') + agoStr(last.at)));
    mid.appendChild(m);
    row.appendChild(mid);
    row.tabIndex = 0;                                  // 键盘也能选：Tab 到条目，回车 / 空格打开
    row.setAttribute('role', 'button');
    const pick = () => {
      remember(f.id);
      state.open = '';
      paintList();
      paintDetail();
    };
    row.addEventListener('click', pick);
    row.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pick(); }
    });
    return row;
  }

  function paintList() {
    if (!desk) return;
    listBox.innerHTML = '';
    const q = state.q.toLowerCase();
    const gs = ((desk.groups) || []).filter((g) => state.group === 'all' || g.id === state.group);
    let n = 0;
    gs.forEach((g) => {
      const fs = (g.features || []).filter((f) => {
        if (!q) return true;
        return (f.name + ' ' + (f.plain || '') + ' ' + f.script + ' ' + (f.actions || []).map((a) => a.label).join(' ')).toLowerCase().indexOf(q) >= 0;
      });
      if (!fs.length) return;
      if (state.group === 'all') listBox.appendChild(el('div', 'fb-grp', g.title + ' · ' + fs.length));
      fs.forEach((f) => { listBox.appendChild(itemOf(f, g)); n += 1; });
    });
    if (!n) listBox.appendChild(el('div', 'ft-empty', q ? '没有匹配的功能（换个词，或点「全部」）' : '这一组没有功能'));
    const un = ((desk && desk.unregistered) || []).filter((x) => !x.internal).length;
    if (note && desk) note.textContent = (q ? '筛出 ' + n + ' 项' : ((desk.stats || {}).features || n) + ' 项 / ' + ((desk.stats || {}).actions || 0) + ' 个动作')
      + (un ? ' · 另有 ' + un + ' 个未登记（管理总览可收进）' : '')
      + (statusAt ? ' · 开关状态查于 ' + agoStr(statusAt) : ' · 开关状态读取中…');
  }

  // 5. 左栏底部 · 症状带：不要求记功能名，只记「出什么事点什么」
  //    收进 <details> 默认折叠：6 条按钮常驻会吃掉左栏三分之一高度，标题仍在（入口不藏）
  function paintSym() {
    symBox.innerHTML = '';
    const ts = (desk && desk.triage) || [];
    if (!ts.length) return;
    const d = document.createElement('details');
    d.className = 'fb-sym';
    const s = document.createElement('summary');
    s.className = 'fb-sym-h';
    s.textContent = '出什么事点什么（' + ts.length + '）';
    d.appendChild(s);
    ts.forEach((t) => {
      const b = el('button', 'fb-sym-b', t.symptom);
      b.type = 'button';
      b.title = (t.tip || '') + ' → ' + (t.featureName || '') + ' · ' + (t.actionLabel || '');
      b.addEventListener('click', () => {
        remember(t.feature);
        state.group = 'all';
        state.q = '';
        search.value = '';
        paintChips();
        paintList();
        paintDetail();
      });
      d.appendChild(b);
    });
    symBox.appendChild(d);
  }

  // 5b. 配置块：有配置给当前值 + 真源；没有配置就明说「无配置项」，不造假开关
  function reveal(p) {
    const api = window.app && window.app.app;
    if (!api) { say('这个宿主没有打开文件的能力（重启一次工作台）', true, 7000); return; }
    const fn = api.revealPath || api.openPath;
    if (!fn) { say('这个宿主没有打开文件的能力（重启一次工作台）', true, 7000); return; }
    Promise.resolve(fn(p)).catch((e) => wbWarn(e, 'feature.reveal'));
  }
  function cfgActive(id, j) {
    if (!j) return false;
    if (id === 'token-guard') return !!j.inBundles;
    if (id === 'token-switch') return !!j.on;
    return !!j.registered;   // 其余插件：patch 里登记过就算启用（记忆回响 / 聊天档案 / 社交策略）
  }
  function srcRow(c, extra) {
    const row = el('div', 'fb-cfg-src');
    const t = el('span', '', '真源：' + (c.source || '（未声明）'));
    t.title = c.sourceAbs || c.source || '';
    row.appendChild(t);
    if (c.sourceAbs) {
      const b = el('button', 'fb-btn g', '打开');
      b.type = 'button';
      b.title = c.sourceAbs;
      b.addEventListener('click', () => reveal(c.sourceAbs));
      row.appendChild(b);
    }
    if (extra) row.appendChild(extra);
    return row;
  }
  function cfgBlock(f, st) {
    const c = f.cfg || { kind: 'none', noWhy: '未声明配置类型' };
    const sec = el('div', 'fb-sec');
    sec.appendChild(el('div', 'fb-sec-h', '配置'));
    const box = el('div', 'fb-cfg');
    sec.appendChild(box);
    if (c.kind === 'none') {
      box.appendChild(el('div', 'fb-cfg-v', '无配置项：' + (c.noWhy || '只读检查 / 一次性动作')));
      return sec;
    }
    if (c.kind === 'plugin') {
      const j = st && st.json;
      if (!j) {
        box.appendChild(el('div', 'fb-cfg-v', st ? '状态解析失败：脚本没给出 JSON（看下面的文本输出）' : '状态读取中…'));
      } else if (!cfgActive(f.id, j)) {
        box.appendChild(el('div', 'fb-cfg-v', '未启用（用下面的动作装上 / 打开）'));
      } else {
        (c.fields || []).forEach((fd) => {
          const v = (fd.from === 'mode') ? j.mode : (j.values ? j.values[fd.from] : null);
          const row = el('div', 'fb-cfg-row');
          row.appendChild(el('span', 'fb-cfg-k', fd.label));
          row.appendChild(el('span', 'fb-cfg-v', v == null || v === '' ? '未写入' : String(v)));
          box.appendChild(row);
        });
        if (c.fixed) box.appendChild(el('div', 'fb-cfg-src', '固定策略：' + c.fixed));
        if (j.lines && j.lines.length === 2) box.appendChild(el('div', 'fb-cfg-src', '写在第 ' + j.lines[0] + '–' + j.lines[1] + ' 行'));
        if (j.yaml && j.yaml.ok === false) box.appendChild(el('div', 'fb-cfg-err', '配置解析失败：' + (j.yaml.error || 'YAML 读不了')));
      }
      const actId = (!cfgActive(f.id, st && st.json) && (f.actions || []).some((a) => a.id === 'apply'))
        ? 'apply' : c.action;
      const act = (f.actions || []).filter((a) => a.id === actId)[0];
      let go = null;
      if (act) {
        go = el('button', 'fb-btn', act.id === 'apply' ? '去装' : '去改');
        go.type = 'button';
        go.title = '打开「' + act.label + '」表单，当前值已预填；改完要重启整壳';
        go.addEventListener('click', () => {
          const key = f.id + '.' + act.id;
          const j2 = statusOf[f.id] && statusOf[f.id].json;
          const pre = {};
          (c.fields || []).forEach((fd) => {
            let v = null;
            if (j2) v = (fd.from === 'mode') ? j2.mode : (j2.values ? j2.values[fd.from] : null);
            if (v != null && v !== '') pre[fd.key] = String(v);
          });
          state.form[key] = Object.assign({}, state.form[key] || {}, pre);
          state.open = key;
          paintDetail();
        });
      }
      box.appendChild(el('div', 'fb-cfg-src', '改完要重启整壳（不是只重启引擎，旧 token 会失效）'));
      box.appendChild(srcRow(c, go));
      return sec;
    }
    // 机器层 / 配置在别处：只指路，不给假编辑
    if (c.note) box.appendChild(el('div', 'fb-cfg-v', c.note));
    if (f.id === 'env-selftest' && desk.machine) {
      const m = desk.machine, ports = m.ports || {};
      const chips = el('div', 'fb-cfg-chips');
      ['dsh', 'site', 'preview', 'webAi'].forEach((k) => {
        if (ports[k] != null) chips.appendChild(el('span', 'fb-cfg-chip', k + ' ' + ports[k]));
      });
      if (m.nodeExe) chips.appendChild(el('span', 'fb-cfg-chip', 'node ' + m.nodeExe));
      box.appendChild(chips);
    }
    box.appendChild(srcRow(c));
    return sec;
  }

  // 6. 右栏 · 详情：标题 / 说明 / 配置 / 状态 / 动作 / 表单 / 输出 / 接着做
  function paintDetail() {
    if (!desk) return;
    detailBox.innerHTML = '';
    const f = featureOf(state.sel);
    if (!f) {
      detailBox.appendChild(el('div', 'fb-hint', '左边选一个功能：这里会显示说明、动作按钮、参数表单和输出。'));
      return;
    }
    const g = groupOf(f.id);
    const head2 = el('div', 'fb-dt-h');
    const title = el('div', 'fb-dt-title');
    title.appendChild(el('h2', 'fb-dt-name', f.name));
    if (f.freq === 'daily') title.appendChild(el('span', 'fb-tag daily', '日常'));
    if (f.freq === 'rare') title.appendChild(el('span', 'fb-tag', '低频'));
    if (f.restart) title.appendChild(el('span', 'fb-tag warn', '改完重启整壳'));
    if (!f.ok) title.appendChild(el('span', 'fb-tag err', '脚本不在'));
    head2.appendChild(title);
    head2.appendChild(el('div', 'fb-dt-sub',
      (g ? g.title + ' · ' : '') + f.script + (f.ok ? '' : ' · 脚本不在，按钮不可用') + (GROUP === 'all' ? '' : ' · 只有这一组')));
    detailBox.appendChild(head2);
    detailBox.appendChild(el('div', 'fb-dt-plain', f.plain || ''));
    if (f.also) detailBox.appendChild(el('div', 'fb-also', '别处也有：' + f.also));
    if (f.why && (!cfg.ui || cfg.ui.showWhy !== false)) {
      const d = document.createElement('details');
      d.className = 'fb-why';
      const s = document.createElement('summary');
      s.textContent = '背景：为什么以前只给命令行';
      d.appendChild(s);
      const p = el('div', '', f.why);
      d.appendChild(p);
      detailBox.appendChild(d);
    }
    // 6a. 配置：每项都有配置位；空的也明说，不造假开关
    const st = statusOf[f.id];
    detailBox.appendChild(cfgBlock(f, st));

    // 6b. 开关类：原始状态后补，不挡别的
    if (st) {
      const sec = el('div', 'fb-sec');
      sec.appendChild(el('div', 'fb-sec-h', '当前开关状态（原始输出）'));
      sec.appendChild(el('div', 'fb-status', st.text || '（没有输出）'));
      detailBox.appendChild(sec);
    }

    // 6b. 动作按钮：上次跑的是哪条，就在按钮上标 ✓ / ✗
    const acts = el('div', 'fb-acts');
    (f.actions || []).forEach((a) => {
      const last = cfg.last && cfg.last[f.id];
      const mark = (last && last.action === a.id) ? (last.ok ? ' ✓' : ' ✗') : '';
      const btn = el('button', 'fb-btn' + (a.danger === 'write' ? ' w' : '') + (a.danger === 'destructive' ? ' d' : ''), a.label + mark);
      btn.type = 'button';
      btn.disabled = !f.ok;
      btn.title = (a.danger === 'destructive' ? '会覆盖 / 搬运真实文件：要手打「确认」才放行 → '
        : (a.danger === 'write' ? '会改真实配置 / 文件：' : '只读：')) + f.script + ' ' + a.label;
      btn.addEventListener('click', () => onAction(f, a, btn));
      acts.appendChild(btn);
    });
    detailBox.appendChild(acts);

    // 6c. 参数表单：一次只开一条动作的表单（再点同一条就收起）
    const key = state.open;
    if (key) {
      const dot = key.indexOf('.');
      if (key.slice(0, dot) === f.id) {
        const a = (f.actions || []).filter((x) => x.id === key.slice(dot + 1))[0];
        if (a) detailBox.appendChild(formOf(f, a));
      }
    }

    // 6d. 输出区：这条功能上一次 / 正在跑的结论（换到别的功能再切回来也还在）
    const out = outOf(f);
    if (out) detailBox.appendChild(out);

    // 6e. 接着做：跑成功后把下一步摆在下面（点了只跳卡，不代跑）
    const done = runs[f.id];
    const nx = (f.next || []).filter((x) => x.ok);
    if (done && done.state === 'done' && done.res && done.res.ok && nx.length) {
      const bar = el('div', 'fb-next');
      bar.appendChild(el('span', 'fb-next-h', '接着做'));
      nx.forEach((x) => {
        const b = el('button', 'fb-btn g', x.name || x.id);
        b.type = 'button';
        b.addEventListener('click', () => { remember(x.id); state.open = ''; paintList(); paintDetail(); });
        bar.appendChild(b);
      });
      detailBox.appendChild(bar);
    }
  }

  // 6f. 点动作：要参数 / 破坏性 → 开表单；写 → 连点两次；只读 → 直接跑
  function onAction(f, a, btn) {
    if (!f.ok) { say('脚本不在了：' + f.script, true, 8000); return; }
    const key = f.id + '.' + a.id;
    if (a.danger === 'destructive' || (a.inputs || []).length) {
      state.open = (state.open === key ? '' : key);
      paintDetail();
      return;
    }
    if (a.danger === 'write' && cfg.ui && cfg.ui.confirmAgain) {
      const now = Date.now();
      if (!(btn._armed && now - btn._armed < 6000)) {
        btn._armed = now;
        btn.textContent = '再点一次确认';
        say('「' + f.name + ' · ' + a.label + '」会改真实配置，6 秒内再点一次才执行。', false, 6000);
        setTimeout(() => { if (!disposed) paintDetail(); }, 6200);
        return;
      }
      btn._armed = 0;
    }
    runAction(f, a, {}, false);
  }

  // 6g. 参数表单：值随输入即时记在 state.form，收起来再开不丢
  function formOf(f, a) {
    const key = f.id + '.' + a.id;
    const box = el('div', 'fb-form');
    box.appendChild(el('div', 'fb-form-h', '参数 · ' + a.label));
    const saved = state.form[key] || (cfg.params && cfg.params[key]) || {};
    const inputs = el('div', 'fb-inputs');
    const getters = {};
    (a.inputs || []).forEach((s) => {
      const row = el('div', 'fb-in');
      row.appendChild(el('label', 'fb-in-l', s.label + (s.required ? ' *' : '')));
      const holder = el('div', 'fb-in-box');
      let input;
      if (s.kind === 'select' || s.kind === 'scene' || s.kind === 'memscene') {
        input = el('select', 'fb-input');
        const src = s.kind === 'select' ? (s.options || [])
          : (s.kind === 'scene' ? (desk.scenes || []) : (desk.memScenes || []).map((n) => ({ v: n, t: n })));
        const opts = src.map((o) => ({ v: o.id || o.v, t: o.name || o.t }));
        opts.forEach((o) => { const op = el('option', '', o.t); op.value = o.v; input.appendChild(op); });
        const want = saved[s.key] || s.def || (opts[0] && opts[0].v) || '';
        if (want) input.value = want;
      } else if (s.long) {
        input = el('textarea', 'fb-input');
        input.value = saved[s.key] || s.def || '';
        input.placeholder = s.hint || '';
      } else {
        input = el('input', 'fb-input');
        input.value = saved[s.key] || s.def || '';
        input.placeholder = s.hint || '';
        if (s.kind === 'number') input.inputMode = 'decimal';
      }
      holder.appendChild(input);
      if (s.kind === 'file' || s.kind === 'dir') {
        const pick = el('button', 'fb-btn g', '选…');
        pick.type = 'button';
        pick.addEventListener('click', () => {
          const api = (window.app && (s.kind === 'file' ? window.app.pickFile : window.app.pickFolder));
          if (!api) { say('这个宿主没有选择器（要重启一次工作台）', true, 6000); return; }
          Promise.resolve(api()).then((p) => { if (p) input.value = p; }).catch((e) => wbWarn(e, 'feature.pick'));
        });
        holder.appendChild(pick);
      }
      row.appendChild(holder);
      if (s.hint) row.appendChild(el('div', 'fb-in-h', s.hint));
      inputs.appendChild(row);
      getters[s.key] = () => {
        const v = String(input.value || '').trim();
        state.form[key] = state.form[key] || {};
        state.form[key][s.key] = v;
        return v;
      };
    });
    box.appendChild(inputs);

    // 破坏性动作的保护行：手打「确认」两个字才解锁（比连点两次更难误触）
    let gate = null;
    if (a.danger === 'destructive') {
      const g = el('div', 'fb-in');
      g.appendChild(el('label', 'fb-in-l', '保护 *'));
      const gb = el('div', 'fb-in-box');
      gate = el('input', 'fb-input fb-gate');
      gate.placeholder = '手打「确认」两个字（会覆盖 / 搬运真实文件）';
      gb.appendChild(gate);
      g.appendChild(gb);
      box.appendChild(g);
    }
    const bar = el('div', 'fb-form-bar');
    const run = el('button', 'fb-btn' + (a.danger === 'destructive' ? ' d' : (a.danger === 'write' ? ' w' : '')), '执行 ' + a.label);
    run.type = 'button';
    run.disabled = a.danger === 'destructive';
    if (a.danger === 'destructive') {
      gate.addEventListener('input', () => { run.disabled = String(gate.value || '').trim() !== '确认'; });
    }
    run.addEventListener('click', () => {
      if (a.danger === 'destructive' && String((gate && gate.value) || '').trim() !== '确认') {
        say('「' + f.name + ' · ' + a.label + '」要手打「确认」两个字才放行。', true, 6000);
        return;
      }
      const vals = {};
      Object.keys(getters).forEach((k) => { vals[k] = getters[k](); });
      state.open = '';
      paintDetail();
      runAction(f, a, vals, true);
    });
    bar.appendChild(run);
    const close = el('button', 'fb-btn g', '收起');
    close.type = 'button';
    close.addEventListener('click', () => { state.open = ''; paintDetail(); });
    bar.appendChild(close);
    box.appendChild(bar);
    return box;
  }

  // 6h. 跑一条：先置「跑着…」（封装 / 检查可能十几分钟，必须有停），回来再落结果
  function runAction(f, a, vals, persist) {
    runs[f.id] = { aid: a.id, label: a.label, state: 'running', t0: Date.now() };
    paintDetail();
    const t0 = Date.now();
    Promise.resolve(A.run(f.id, a.id, vals)).then((r) => {
      if (disposed) return;
      runs[f.id] = { aid: a.id, label: a.label, state: 'done', res: r || {}, ms: Date.now() - t0 };
      // 列表与按钮上的「上次」当场更新，不用等下一次刷新
      const at = Math.floor(Date.now() / 1000);
      cfg.last = cfg.last || {};
      cfg.last[f.id] = { action: a.id, at: at, ok: !!(r && r.ok), reason: String((r && (r.reason || r.error || r.msg)) || '') };
      paintList();
      paintDetail();
      if (window.__tbsToast) {
        window.__tbsToast((r && r.ok) ? ('完成：' + f.name + ' · ' + a.label) : ('没成：' + ((r && (r.reason || r.error)) || '原因见右栏输出')), !(r && r.ok), 8000);
      }
      if (r && r.ok && persist) {
        const patch = {};
        patch[f.id + '.' + a.id] = vals;
        Promise.resolve(A.configSet({ params: patch })).catch((e) => wbWarn(e, 'feature.saveParams'));
      }
    }).catch((e) => {
      if (disposed) return;
      wbWarn(e, 'feature.run');
      runs[f.id] = { aid: a.id, label: a.label, state: 'done', res: { ok: false, error: '调用出错：' + ((e && e.message) || e) }, ms: Date.now() - t0 };
      paintList();
      paintDetail();
    });
  }

  // 6i. 输出：跑着给「停」；跑完给结论 / 全文日志 / 截断提示
  function outOf(f) {
    const r = runs[f.id];
    if (!r) return null;
    const box = el('div', 'fb-out');
    if (r.state === 'running') {
      const row = el('div', 'fb-out-run');
      row.appendChild(el('span', '', '跑着…（' + r.label + '）'));
      if (typeof A.kill === 'function') {
        const stop = el('button', 'fb-btn g', '停');
        stop.type = 'button';
        stop.addEventListener('click', () => {
          Promise.resolve(A.kill(f.id, r.aid)).then((k) => {
            say((k && k.msg) || '已发停止信号', false, 5000);
            if (k && k.ok) { stop.disabled = true; stop.textContent = '已停'; }
          }).catch((e) => wbWarn(e, 'feature.kill'));
        });
        row.appendChild(stop);
      }
      box.appendChild(row);
      return box;
    }
    const res = r.res || {};
    const ok = !!res.ok;
    const headTxt = (ok ? '✓ ' : '✗ ')
      + (ok ? (res.msg || '完成') : (res.reason || res.error || res.msg || '没回话'))
      + (r.ms ? ' · ' + (r.ms / 1000).toFixed(1) + ' 秒' : '');
    box.appendChild(el('div', 'fb-out-h ' + (ok ? 'ok' : 'err'), headTxt));
    box.appendChild(el('pre', 'fb-out-pre', String(res.out || res.error || '（没有输出）').slice(0, 6000)));
    if (res.logPath) {
      const bar = el('div', 'fb-acts');
      const open = el('button', 'fb-btn g', '打开完整日志');
      open.type = 'button';
      open.title = res.logPath;
      open.addEventListener('click', () => {
        const APP = window.app && window.app.app;
        const fn = APP && (APP.revealPath || APP.openPath);
        if (!fn) { say('这个宿主没有打开文件的能力（要重启一次工作台）', true, 6000); return; }
        Promise.resolve(fn(res.logPath)).catch((e) => wbWarn(e, 'feature.openLog'));
      });
      bar.appendChild(open);
      box.appendChild(bar);
    }
    return box;
  }

  // 7. 装载：清单 + 配置先出（毫秒级），开关状态后补（它要起子进程，慢的是它）
  function load() {
    const my = ++loadSeq;
    if (note) note.textContent = '读取中…';
    Promise.all([Promise.resolve(A.list()), Promise.resolve(A.configGet())]).then((arr) => {
      if (disposed || my !== loadSeq) return;
      desk = arr[0] || null;
      cfg = (arr[1] && arr[1].cfg) || { ui: {}, params: {}, last: {} };
      if (!desk || !desk.ok) {
        listBox.innerHTML = '';
        listBox.appendChild(el('div', 'ft-empty', '读不到功能清单：' + ((desk && desk.error) || '主进程没回话')));
        detailBox.innerHTML = '';
        if (note) note.textContent = '失败';
        return;
      }
      if (!state.sel || !featureOf(state.sel)) {
        const first = pickDefault();
        state.sel = first ? first.id : '';
      }
      paintChips();
      paintList();
      paintDetail();
      paintSym();
      Promise.resolve().then(() => A.status()).then((st) => {
        if (disposed || my !== loadSeq) return;
        statusAt = Math.floor(((st && st.at) || 0) / 1000);            // 主进程给的是毫秒，这里统一成秒
        if (st && st.rows) st.rows.forEach((x) => { statusOf[x.id] = x; });
        paintList();
        if (featureOf(state.sel)) paintDetail();
      }).catch((e) => {
        wbWarn(e, 'feature.status');
        if (disposed || my !== loadSeq) return;
        if (note) note.textContent = ((desk.stats || {}).features || 0) + ' 项 · 开关状态这次没查成（点 ↻ 重试）';
      });
    }).catch((e) => {
      wbWarn(e, 'feature.load');
      listBox.innerHTML = '';
      listBox.appendChild(el('div', 'ft-empty', '装载失败：' + ((e && e.message) || e)));
      if (note) note.textContent = '失败';
    });
  }

  // 7a. 默认选中：上次看的那项 → 第一项「日常」→ 清单第一项
  function pickDefault() {
    const gs = (desk && desk.groups) || [];
    for (let i = 0; i < gs.length; i++) {
      const fs = (gs[i].features || []).filter((f) => f.freq === 'daily');
      if (fs.length) return fs[0];
    }
    for (let i = 0; i < gs.length; i++) if ((gs[i].features || []).length) return gs[i].features[0];
    return null;
  }

  // 8. 右栏「去改」跳过来：选中这一项，并打开对应动作表单（当前值由右栏预填）
  function onJump(ev) {
    const d = ev && ev.detail;
    if (!d || !d.id || disposed) return;
    remember(d.id);
    state.group = 'all';
    state.q = '';
    search.value = '';
    paintChips();
    if (d.action) {
      const key = d.id + '.' + d.action;
      if (d.prefill) state.form[key] = Object.assign({}, state.form[key] || {}, d.prefill);
      state.open = key;
    } else {
      state.open = '';
    }
    paintList();
    paintDetail();
  }
  function onCfgChanged() { load(); }
  window.addEventListener('feature:cfg-changed', onCfgChanged);
  window.addEventListener('feature:jump', onJump);
  load();
  return () => {
    disposed = true;
    window.removeEventListener('feature:cfg-changed', onCfgChanged);
    window.removeEventListener('feature:jump', onJump);
  };
};

/* ══════════════════════════════════════════════════════════════════
   工作台控制台 · 管理总览（type = "feature-config"）
   2026-11-18 升级：从「配置与记录」改成管理总览。配置页回答三件事——
   哪些插件能改 / 当前值是什么 / 真源在哪；机器层与「配置在别处」只指路；
   没有配置的项集中列出来并写明原因，不造假开关。
   编辑入口仍只在左栏详情（一次一件事），这里只做总览 + 去改（跳过去并预填）。
   ⛔ 真实开关仍写 profile patch / 机器配置.json；这里只管本机策略 工具策略.json。
   ══════════════════════════════════════════════════════════════════ */

renderers['feature-config'] = (body, meta, head) => {
  const A = window.app && window.app.feature;
  body.classList.add('fc-body');
  if (!A || typeof A.configGet !== 'function') {
    body.appendChild(el('div', 'ft-empty', '这个宿主没有功能台（preload 还是旧的）—— 重启一次工作台。'));
    return () => {};
  }

  // 0. 上次看的那一页（config / recent / logs）；没存过就先按「有没有记录」挑默认
  const state = { tab: 'config' };
  let tabSaved = false;
  try {
    const t = sessionStorage.getItem('fc.tab');
    if (t === 'config' || t === 'pref' || t === 'recent' || t === 'logs') { state.tab = t === 'pref' ? 'config' : t; tabSaved = true; }
  } catch (e) { tabSaved = false; console.warn('[配置] 读取上次页签失败', (e && e.message) || e); }

  let cfg = { ui: {} }, desk = null, stRows = {}, policyDraft = {}, disposed = false, loadSeq = 0;
  let note = null, tabsBox = null, pageBox = null;

  // 1. 头部：条数 + 手动刷新（只读）
  if (head) {
    head.classList.add('file-head');
    const acts = el('div', 'file-head-acts');
    note = el('span', 'fc-note', '读取中…');
    const rl = el('button', 'file-refresh', '↻');
    rl.title = '重读偏好、最近记录与日志（只读）';
    rl.addEventListener('click', (ev) => { ev.stopPropagation(); load(); });
    acts.appendChild(note);
    acts.appendChild(rl);
    head.appendChild(acts);
  }

  // 2. 骨架：上三页签，下面一页内容（页签常驻，不藏入口）
  tabsBox = el('div', 'fc-tabs');
  tabsBox.setAttribute('role', 'tablist');
  body.appendChild(tabsBox);
  pageBox = el('div', 'fc-page');
  body.appendChild(pageBox);

  function recentOf() { return (desk && desk.recent) || []; }
  function logsOf() { return (desk && desk.logs) || []; }
  function agoStr(sec) {
    const s = Number(sec) || 0;
    if (!s) return '';
    const d = Math.max(0, Math.floor(Date.now() / 1000) - s);
    if (d < 60) return '刚刚';
    if (d < 3600) return Math.floor(d / 60) + ' 分钟前';
    if (d < 86400) return Math.floor(d / 3600) + ' 小时前';
    return Math.floor(d / 86400) + ' 天前';
  }
  function say(msg, bad, ms) { if (window.__tbsToast) window.__tbsToast(msg, bad, ms); }
  function reveal(p) {
    const api = window.app && window.app.app;
    if (!p) { say('还没有这个路径：先跑一次动作', true, 6000); return; }
    const fn = api && (api.revealPath || api.openPath);
    if (!fn) { say('这个宿主没有打开文件的能力（要重启一次工作台）', true, 6000); return; }
    Promise.resolve(fn(p)).catch((e) => wbWarn(e, 'feature.reveal'));
  }
  function openLog(p) {
    const api = window.app && window.app.app;
    if (!api || !api.openPath) { say('这个宿主没有打开文件的能力（要重启一次工作台）', true, 6000); return; }
    Promise.resolve(api.openPath(p)).catch((e) => wbWarn(e, 'feature.openLog'));
  }

  // 3. 页签：配置 / 最近 N / 日志 N（数字来自后端，不自己数）
  function paintTabs() {
    tabsBox.innerHTML = '';
    const rc = recentOf().length, lg = logsOf().length;
    const tabs = [
      { id: 'config', text: '配置' },
      { id: 'recent', text: rc ? '最近 ' + rc : '最近' },
      { id: 'logs', text: lg ? '日志 ' + lg : '日志' },
    ];
    tabs.forEach((t) => {
      const b = el('button', 'fc-tab' + (state.tab === t.id ? ' on' : ''), t.text);
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', state.tab === t.id ? 'true' : 'false');
      b.addEventListener('click', () => {
        if (state.tab === t.id) return;
        state.tab = t.id;
        tabSaved = true;
        try { sessionStorage.setItem('fc.tab', t.id); } catch (e) { console.warn('[配置] 记住页签失败', (e && e.message) || e); }
        paintTabs();
        paintPage();
      });
      tabsBox.appendChild(b);
    });
  }

  // 4. 偏好：两个开关 + 数据在哪 + 清理（一次只做一件事，危险动作仍是两步）
  function switchRow(title, sub, key) {
    const row = el('div', 'fc-row');
    const mid = el('div', 'fc-row-mid');
    mid.appendChild(el('div', 'fc-row-t', title));
    if (sub) mid.appendChild(el('div', 'fc-row-s', sub));
    row.appendChild(mid);
    const on = !!(cfg.ui && cfg.ui[key]);
    const sw = el('button', 'fc-sw' + (on ? ' on' : ''));
    sw.type = 'button';
    sw.setAttribute('role', 'switch');
    sw.setAttribute('aria-checked', on ? 'true' : 'false');
    sw.title = (on ? '当前：开（点击关闭）' : '当前：关（点击打开）') + ' · ' + title;
    sw.addEventListener('click', () => {
      const want = !sw.classList.contains('on');
      const paint = (v) => {
        sw.classList.toggle('on', v);
        sw.setAttribute('aria-checked', v ? 'true' : 'false');
        sw.title = (v ? '当前：开（点击关闭）' : '当前：关（点击打开）') + ' · ' + title;
      };
      paint(want);                                   // 先动再落盘：网络慢也不像卡住
      Promise.resolve(A.configSet({ ui: { [key]: want } })).then((r) => {
        cfg = (r && r.cfg) || cfg;
        window.dispatchEvent(new Event('feature:cfg-changed'));
        say('已保存：' + title + (want ? '（开）' : '（关）'), false, 5000);
      }).catch((e) => {
        paint(!want);                                // 失败退回原状态，不假装成功
        wbWarn(e, 'feature.cfg');
        say('保存没成：' + ((e && e.message) || e), true, 8000);
      });
    });
    row.appendChild(sw);
    return row;
  }

  // 4. 配置页：插件（能改）/ 机器层（只读）/ 在别处（指路）/ 工具策略 / 界面偏好 / 无配置项 / 清理
  function featuresOf() {
    const out = [];
    ((desk && desk.groups) || []).forEach((g) => (g.features || []).forEach((f) => out.push(f)));
    return out;
  }
  function cfgKind(f) { return (f.cfg && f.cfg.kind) || 'none'; }
  function statusJson(id) { return (stRows[id] && stRows[id].json) || null; }
  function pluginActive(id, j) {
    if (!j) return false;
    if (id === 'token-guard') return !!j.inBundles;
    if (id === 'token-switch') return !!j.on;
    return !!j.registered;   // 其余插件：patch 里登记过就算启用（记忆回响 / 聊天档案 / 社交策略）
  }
  function pluginValue(f, j, fd) {
    if (!j) return null;
    return fd.from === 'mode' ? j.mode : (j.values ? j.values[fd.from] : null);
  }
  function prefillOf(f, j) {
    const pre = {};
    ((f.cfg && f.cfg.fields) || []).forEach((fd) => {
      const v = pluginValue(f, j, fd);
      if (v != null && v !== '') pre[fd.key] = String(v);
    });
    return pre;
  }
  function cfgActionOf(f, j) {
    const act = (f.cfg || {}).action;
    if (!pluginActive(f.id, j) && (f.actions || []).some((a) => a.id === 'apply')) return 'apply';
    return act;
  }
  function goChange(f, j) {
    const actId = cfgActionOf(f, j);
    if (!actId) return;
    window.dispatchEvent(new CustomEvent('feature:jump', { detail: { id: f.id, action: actId, prefill: prefillOf(f, j) } }));
  }
  function pluginCard(f) {
    const j = statusJson(f.id), c = f.cfg || {};
    const act = pluginActive(f.id, j);
    const card = el('div', 'fc-plug');
    const top = el('div', 'fc-plug-h');
    top.appendChild(el('span', 'fb-dot ' + (j ? (act ? 'ok' : 'err') : ''), '●'));
    top.appendChild(el('span', 'fc-plug-n', f.name));
    card.appendChild(top);
    let stateTxt = '状态读取中…';
    if (j) {
      if (f.id === 'token-guard') stateTxt = (act ? '已启用' : '未启用') + ' · ' + (j.mode || '模式未写');
      else if (f.id === 'token-switch') stateTxt = act ? '已打开' : '未打开（出厂状态）';
      else stateTxt = (act ? '已登记' : '未登记') + ' · ' + (j.mode || '模式未写');
    }
    card.appendChild(el('div', 'fc-plug-s', stateTxt));
    // 只在启用时显示值：未启用时残留的 mode / 阈值会误导成「生效中」
    if (act && (c.fields || []).length) {
      const vals = el('div', 'fc-vals');
      (c.fields || []).forEach((fd) => {
        const v = pluginValue(f, j, fd);
        vals.appendChild(el('span', 'fc-val', fd.label + ' ' + (v == null || v === '' ? '未写入' : v)));
      });
      card.appendChild(vals);
    }
    card.appendChild(el('div', 'fc-plug-s', '真源：' + (c.source || '未声明')));
    const bar = el('div', 'fc-plug-b');
    const go = el('button', 'fc-btn', cfgActionOf(f, j) === 'apply' ? '去装' : '去改');
    go.type = 'button';
    go.title = '跳到左栏这一项并打开表单，当前值已预填';
    go.addEventListener('click', () => goChange(f, j));
    bar.appendChild(go);
    if (c.sourceAbs) {
      const open = el('button', 'fc-btn g', '打开');
      open.type = 'button';
      open.title = c.sourceAbs;
      open.addEventListener('click', () => reveal(c.sourceAbs));
      bar.appendChild(open);
    }
    card.appendChild(bar);
    return card;
  }
  function cfgSourceRows() {
    const srcs = (desk && desk.configSources) || [];
    if (!srcs.length) { pageBox.appendChild(el('div', 'fc-empty', '读不到配置源清单')); return; }
    srcs.forEach((s) => {
      const row = el('div', 'fc-row');
      const mid = el('div', 'fc-row-mid');
      mid.appendChild(el('div', 'fc-row-t', s.label + (s.exists ? '' : '（不存在，用默认值）')));
      mid.appendChild(el('div', 'fc-row-s', (s.note || '') + ' · ' + (s.exists ? (Math.round(s.size / 1024) + ' KB') : '未建')));
      row.appendChild(mid);
      const open = el('button', 'fc-btn g', '打开');
      open.type = 'button';
      open.disabled = !s.exists;
      open.addEventListener('click', () => reveal(s.path));
      row.appendChild(open);
      pageBox.appendChild(row);
    });
  }
  function machineSection() {
    const m = desk && desk.machine;
    pageBox.appendChild(el('div', 'fc-grp-h', '机器层（只读）'));
    if (!m) { pageBox.appendChild(el('div', 'fc-empty', '机器配置读不到（引擎数据\\.dsh\\机器配置.json）')); return; }
    const ports = m.ports || {};
    const vals = el('div', 'fc-vals');
    ['dsh', 'site', 'preview', 'webAi'].forEach((k) => { if (ports[k] != null) vals.appendChild(el('span', 'fc-val', k + ' ' + ports[k])); });
    pageBox.appendChild(vals);
    if (m.nodeExe) pageBox.appendChild(el('div', 'fc-row-s', 'node：' + m.nodeExe));
    if (m.workbenchRoot) pageBox.appendChild(el('div', 'fc-row-s', '工作台：' + m.workbenchRoot));
  }
  function policySection() {
    const pol = (desk && desk.policy) || {}, defs = (desk && desk.policyDef) || {};
    const list = [
      ['statusCacheSec', '状态缓存（秒）'],
      ['maxRunning', '同时最多跑'],
      ['outputCapChars', '单条输出上限（字）'],
      ['outputHeadChars', '留头（字）'],
      ['outputTailChars', '留尾（字）'],
      ['uiTextChars', '界面显示上限（字）'],
      ['logKeepPerFeature', '每功能日志保留（份）'],
      ['recentCount', '最近记录条数'],
      ['logListCount', '日志列条数'],
    ];
    pageBox.appendChild(el('div', 'fc-grp-h', '工具策略'));
    pageBox.appendChild(el('div', 'fc-grp-p', '存 外壳\\data\\工具策略.json；改完立即生效（不用重启）。'));
    const box = el('div', 'fc-policy');
    list.forEach((item) => {
      const k = item[0], label = item[1];
      const row = el('div', 'fc-pin');
      row.appendChild(el('span', 'fc-pin-l', label));
      const input = el('input', 'fc-pin-i');
      input.type = 'number';
      input.value = String(policyDraft[k] != null ? policyDraft[k] : (pol[k] != null ? pol[k] : ''));
      input.addEventListener('input', () => { policyDraft[k] = input.value; });
      row.appendChild(input);
      box.appendChild(row);
    });
    pageBox.appendChild(box);
    const bar = el('div', 'fc-plug-b');
    const save = el('button', 'fc-btn', '保存策略');
    save.type = 'button';
    save.addEventListener('click', () => {
      const patch = {};
      list.forEach((item) => { const k = item[0]; if (policyDraft[k] != null && String(policyDraft[k]).trim() !== '') patch[k] = policyDraft[k]; });
      Promise.resolve(A.configSet({ policy: patch })).then((r) => {
        if (!r || !r.ok) throw new Error((r && r.error) || '保存没成');
        say('已保存工具策略（立即生效）', false, 6000);
        load();
      }).catch((e) => { wbWarn(e, 'feature.policy'); say('保存没成：' + ((e && e.message) || e), true, 8000); });
    });
    bar.appendChild(save);
    const resetP = el('button', 'fc-btn g', '恢复默认');
    resetP.type = 'button';
    resetP.title = '写回代码默认值';
    resetP.addEventListener('click', () => {
      Promise.resolve(A.configSet({ policy: defs })).then((r) => {
        if (!r || !r.ok) throw new Error((r && r.error) || '恢复没成');
        say('已恢复默认策略', false, 6000);
        load();
      }).catch((e) => { wbWarn(e, 'feature.policy'); say('恢复没成：' + ((e && e.message) || e), true, 8000); });
    });
    bar.appendChild(resetP);
    pageBox.appendChild(bar);
  }
  function externalSection() {
    const ext = featuresOf().filter((f) => cfgKind(f) === 'external');
    if (!ext.length) return;
    pageBox.appendChild(el('div', 'fc-grp-h', '配置在别处（只指路）'));
    ext.forEach((f) => {
      const c = f.cfg || {};
      const row = el('div', 'fc-row');
      const mid = el('div', 'fc-row-mid');
      mid.appendChild(el('div', 'fc-row-t', f.name));
      mid.appendChild(el('div', 'fc-row-s', (c.note ? c.note + ' ' : '') + '真源：' + (c.source || '未声明')));
      row.appendChild(mid);
      const go = el('button', 'fc-btn', '去改');
      go.type = 'button';
      go.addEventListener('click', () => window.dispatchEvent(new CustomEvent('feature:jump', { detail: { id: f.id } })));
      row.appendChild(go);
      if (c.sourceAbs) {
        const open = el('button', 'fc-btn g', '打开');
        open.type = 'button';
        open.title = c.sourceAbs;
        open.addEventListener('click', () => reveal(c.sourceAbs));
        row.appendChild(open);
      }
      pageBox.appendChild(row);
    });
  }
  // 未登记脚本（2026-11-19）：新脚本头部写一行 `// @功能台 {...}` 就自动进目录；
  // 没写的先在这儿，可一键收进 外壳\data\功能台自动.json（本机、不入库；移出只删登记，不删脚本）。
  function unregisteredSection() {
    const un = (desk && desk.unregistered) || [];
    const adopted = (desk && desk.adopted) || [];
    if (!un.length && !adopted.length) return;
    if (un.length) {
      const open = un.filter((x) => !x.internal).length;
      pageBox.appendChild(el('div', 'fc-grp-h', '未登记脚本 ' + un.length + (open ? '（' + open + ' 个可收进）' : '（都是内部 / 已有入口）')));
      pageBox.appendChild(el('div', 'fc-grp-p', '新脚本头部写一行 `// @功能台 {...}` 就自动进目录；没写的先在这儿。收进 = 记到本机 功能台自动.json，默认只有只读「跑一遍」，要按钮 / 参数仍照 feature-console.js 手写。'));
      un.forEach((x) => {
        const row = el('div', 'fc-row');
        const mid = el('div', 'fc-row-mid');
        mid.appendChild(el('div', 'fc-row-t', x.name + (x.internal ? '（内部 / 已有入口）' : '')));
        mid.appendChild(el('div', 'fc-row-s', x.script + ' · ' + x.reason));
        row.appendChild(mid);
        if (!x.internal) {
          const add = el('button', 'fc-btn', '收进');
          add.type = 'button';
          add.title = '登记到 外壳\\data\\功能台自动.json：只读一条「跑一遍」，脚本本身不改';
          add.addEventListener('click', () => {
            Promise.resolve(A.configSet({ adopt: x.script })).then((r) => {
              if (!r || !r.ok) throw new Error((r && r.error) || '收进没成');
              say('已收进：' + x.name + ' —— 刷新后出现在「自检与发布」组（低频）', false, 6000);
              window.dispatchEvent(new Event('feature:cfg-changed'));
              load();
            }).catch((e) => { wbWarn(e, 'feature.adopt'); say('收进没成：' + ((e && e.message) || e), true, 8000); });
          });
          row.appendChild(add);
        }
        pageBox.appendChild(row);
      });
    }
    if (adopted.length) {
      pageBox.appendChild(el('div', 'fc-grp-h', '已一键收进 ' + adopted.length + ' 项'));
      adopted.forEach((it) => {
        const row = el('div', 'fc-row');
        const mid = el('div', 'fc-row-mid');
        mid.appendChild(el('div', 'fc-row-t', String(it.name || it.script)));
        mid.appendChild(el('div', 'fc-row-s', '只读「跑一遍」· ' + it.script));
        row.appendChild(mid);
        const del = el('button', 'fc-btn g', '移出');
        del.type = 'button';
        del.title = '只删 功能台自动.json 里的这条登记，脚本文件不删';
        del.addEventListener('click', () => {
          Promise.resolve(A.configSet({ drop: it.script })).then((r) => {
            if (!r || !r.ok) throw new Error((r && r.error) || '移出没成');
            say('已移出：' + String(it.name || it.script) + '（脚本没删）', false, 6000);
            window.dispatchEvent(new Event('feature:cfg-changed'));
            load();
          }).catch((e) => { wbWarn(e, 'feature.drop'); say('移出没成：' + ((e && e.message) || e), true, 8000); });
        });
        row.appendChild(del);
        pageBox.appendChild(row);
      });
    }
  }

  function noCfgSection() {
    const none = featuresOf().filter((f) => cfgKind(f) === 'none');
    if (!none.length) return;
    const d = document.createElement('details');
    d.className = 'fc-none';
    const s = document.createElement('summary');
    s.className = 'fc-grp-h';
    s.textContent = '无配置项 ' + none.length + ' 项（只读检查 / 一次性动作）';
    d.appendChild(s);
    none.forEach((f) => {
      const row = el('div', 'fc-none-row');
      row.appendChild(el('span', 'fc-none-n', f.name));
      row.appendChild(el('span', 'fc-none-w', (f.cfg && f.cfg.noWhy) || ''));
      d.appendChild(row);
    });
    pageBox.appendChild(d);
  }

  function pageConfig() {
    const st = (desk && desk.stats) || {};
    const plugins = featuresOf().filter((f) => cfgKind(f) === 'plugin');
    pageBox.appendChild(el('div', 'fc-grp-h', '插件（' + plugins.length + '）· 能改'));
    pageBox.appendChild(el('div', 'fc-grp-p', '当前值来自脚本 --status --json；改完要重启整壳。'));
    plugins.forEach((f) => pageBox.appendChild(pluginCard(f)));
    if (featuresOf().some((f) => cfgKind(f) === 'machine')) machineSection();
    externalSection();
    cfgSourceRows();
    unregisteredSection();
    policySection();
    pageBox.appendChild(el('div', 'fc-grp-h', '界面偏好'));
    pageBox.appendChild(el('div', 'fc-grp-p', '只存本机（外壳\\data\\功能台.json），不进 git。'));
    pageBox.appendChild(switchRow('危险动作二次确认', '写操作第一次点只提醒，6 秒内再点一次才执行（默认开）', 'confirmAgain'));
    pageBox.appendChild(switchRow('显示「背景」说明', '功能台右栏详情里多一段「以前只给命令行」折叠；嫌长可以关', 'showWhy'));
    const file = (desk && desk.file) || '';
    const row = el('div', 'fc-row');
    const mid = el('div', 'fc-row-mid');
    mid.appendChild(el('div', 'fc-row-t', '界面配置文件'));
    mid.appendChild(el('div', 'fc-row-s', file || '（还没生成）'));
    row.appendChild(mid);
    const open = el('button', 'fc-btn g', '打开');
    open.type = 'button';
    open.disabled = !file;
    open.addEventListener('click', () => reveal(file));
    row.appendChild(open);
    pageBox.appendChild(row);
    noCfgSection();
    pageBox.appendChild(el('div', 'fc-grp-h', '清理'));
    const rrow = el('div', 'fc-row');
    const rmid = el('div', 'fc-row-mid');
    rmid.appendChild(el('div', 'fc-row-t', '清空「上次结果」与点击计数'));
    rmid.appendChild(el('div', 'fc-row-s', '只清本机 功能台.json 的 last / hits；真实开关与历史日志都不动'));
    rrow.appendChild(rmid);
    const reset = el('button', 'fc-btn d', '清空');
    reset.type = 'button';
    let armed = 0;
    reset.addEventListener('click', () => {
      const now = Date.now();
      if (!(armed && now - armed < 6000)) {
        armed = now;
        reset.textContent = '再点一次确认';
        say('会清掉所有「上次 ✓/✗」标签与计数，6 秒内再点一次才执行（不会动真实开关）', false, 8000);
        setTimeout(() => { armed = 0; reset.textContent = '清空'; }, 6200);
        return;
      }
      armed = 0;
      reset.textContent = '清空';
      Promise.resolve(A.configSet({ reset: true })).then(() => {
        window.dispatchEvent(new Event('feature:cfg-changed'));
        say('已清空：上次结果与点击计数（日志文件没动）', false, 6000);
        load();
      }).catch((e) => {
        wbWarn(e, 'feature.reset');
        say('清空没成：' + ((e && e.message) || e), true, 8000);
      });
    });
    rrow.appendChild(reset);
    pageBox.appendChild(rrow);
    pageBox.appendChild(el('div', 'fc-foot',
      String(st.features || 0) + ' 个功能 · ' + String(st.actions || 0) + ' 个动作 · 可改 '
      + String((desk.cfgStats || {}).plugin || 0) + ' / 机器层 ' + String((desk.cfgStats || {}).machine || 0)
      + ' / 在别处 ' + String((desk.cfgStats || {}).external || 0) + ' / 无配置 ' + String((desk.cfgStats || {}).none || 0)));
  }

  // 5. 最近：10 条倒序，成没成 / 哪条 / 多久前 / 失败原因都在一行组里
  function pageRecent() {
    const rc = recentOf();
    if (!rc.length) {
      pageBox.appendChild(el('div', 'fc-empty', '还没有记录。到功能台跑任意动作，这里按时间倒序列最近 10 条（成没成、原因、点过几次）。'));
      return;
    }
    rc.forEach((r) => {
      const row = el('div', 'fc-re');
      row.appendChild(el('span', 'fc-re-ic ' + (r.ok ? 'ok' : 'err'), r.ok ? '✓' : '✗'));
      const mid = el('div', 'fc-re-mid');
      mid.appendChild(el('div', 'fc-re-1', (r.feature || r.id) + ' · ' + (r.action || '')));
      const meta = [agoStr(r.at), r.hits > 1 ? '点过 ' + r.hits + ' 次' : ''].filter(Boolean).join(' · ');
      if (!r.ok && r.reason) {
        mid.appendChild(el('div', 'fc-re-2 err', meta + ' · ' + r.reason));
      } else {
        mid.appendChild(el('div', 'fc-re-2', meta || '刚刚'));
      }
      row.appendChild(mid);
      pageBox.appendChild(row);
    });
  }

  // 6. 日志：打开整个目录 + 最近 8 份（文件名 = 功能 + 时间，点一行直接开）
  function pageLogs() {
    const dir = (desk && desk.logDir) || '';
    const top = el('div', 'fc-row');
    const mid = el('div', 'fc-row-mid');
    mid.appendChild(el('div', 'fc-row-t', '历史日志目录'));
    mid.appendChild(el('div', 'fc-row-s', (dir || '外壳\\data\\历史') + ' · 每条动作一份，每功能留最近 ' + String((desk && desk.policy && desk.policy.logKeepPerFeature) || 20) + ' 份'));
    top.appendChild(mid);
    const openDir = el('button', 'fc-btn g', '打开目录');
    openDir.type = 'button';
    openDir.disabled = !dir;
    openDir.addEventListener('click', () => reveal(dir));
    top.appendChild(openDir);
    pageBox.appendChild(top);

    const lg = logsOf();
    if (!lg.length) {
      pageBox.appendChild(el('div', 'fc-empty', '还没有日志。任意功能跑一次，全文就会落到这里，并在这页列出最近 8 份。'));
      return;
    }
    pageBox.appendChild(el('div', 'fc-grp-h', '最近 ' + lg.length + ' 份'));
    lg.forEach((l) => {
      const name = String(l.name || '').replace(/\.log$/i, '');
      const size = l.size >= 1024 ? (Math.round(l.size / 1024) + ' KB') : (String(l.size || 0) + ' B');
      const b = el('button', 'fc-log');
      b.type = 'button';
      b.title = l.path || l.name || '';
      const n = el('span', 'fc-log-n', name);
      b.appendChild(n);
      b.appendChild(el('span', 'fc-log-s', size));
      b.addEventListener('click', () => openLog(l.path));
      pageBox.appendChild(b);
    });
    pageBox.appendChild(el('div', 'fc-foot', '完整全文在文件里；界面里的输出只保留最后 ' + String((desk && desk.policy && desk.policy.uiTextChars) || 6000) + ' 字。'));
  }

  function paintPage() {
    pageBox.innerHTML = '';
    if (state.tab === 'recent') pageRecent();
    else if (state.tab === 'logs') pageLogs();
    else pageConfig();
  }

  // 7. 装载：配置 + 清单 + 开关状态一次读完；页签数字与插件卡都来自同一份数据
  function load() {
    const my = ++loadSeq;
    if (note) note.textContent = '读取中…';
    Promise.all([Promise.resolve(A.configGet()), Promise.resolve(A.list()), Promise.resolve(A.status())]).then((arr) => {
      if (disposed || my !== loadSeq) return;
      cfg = (arr[0] && arr[0].cfg) || { ui: {} };
      desk = (arr[1] && arr[1].ok) ? arr[1] : null;
      stRows = {};
      ((arr[2] && arr[2].rows) || []).forEach((x) => { stRows[x.id] = x; });
      if (!desk) {
        pageBox.innerHTML = '';
        pageBox.appendChild(el('div', 'fc-empty', '读不到功能清单：' + ((arr[1] && arr[1].error) || '主进程没回话')));
        if (note) note.textContent = '失败';
        return;
      }
      policyDraft = Object.assign({}, desk.policy || {});
      if (!tabSaved) state.tab = 'config';        // 默认先看管理总览；最近 / 日志是辅助页
      paintTabs();
      paintPage();
      if (note) note.textContent = '配置 ' + String((desk.cfgStats || {}).plugin || 0) + ' · 最近 ' + recentOf().length + ' · 日志 ' + logsOf().length;
    }).catch((e) => {
      wbWarn(e, 'feature.cfgLoad');
      pageBox.innerHTML = '';
      pageBox.appendChild(el('div', 'fc-empty', '读不到配置：' + ((e && e.message) || e)));
      if (note) note.textContent = '失败';
    });
  }

  load();
  return () => { disposed = true; };
};
/* ==================================================================
   工作台控制台 · 症状表（type = "feature-triage"）
   目的：不要求人记住 100 项功能，只记 6 条「出什么事 → 点哪张卡」。
   数据来自 feature-console.js 的 TRIAGE（feature:list 一起下发），点按钮只「跳过去」，不代你执行。
   ================================================================== */

renderers.rail = (body, meta) => {
  body.classList.add('code-rail');
  // showLabel=true：按钮变成「图标 + 一行小字」的竖排条（场景设置工具条用这种）；
  // 不写就是程序开发那种 30×30 只有图标的窄条。
  const withLabel = !!meta.showLabel;
  if (withLabel) body.classList.add('has-label');
  // 「能力」按钮永远排在工具条最后一枚（2026-11-30 用户定）：新增按钮一律插在它前面。
  // 不靠 json 里恰好写对顺序 —— 渲染时把 scene-abil:* 的项统一挪到最后（其余项保持原序，多枚能力也一起后移）。
  const allItems = Array.isArray(meta.items) ? meta.items.slice() : [];
  const isAbil = function (it) { return /^scene-abil:/.test(String((it && it.open) || '')); };
  const items = allItems.filter(function (it) { return !isAbil(it); }).concat(allItems.filter(isAbil));
  const rows = [];
  const apiOf = (id) => {
    try { return (window.__kunDrawers || {})[id] || null; } catch (e) { return null; }
  };
  const anySwapOpen = () => items.some(function (it) {
    if (it.kind !== 'drawer') return false;
    const api = apiOf(it.target);
    return !!(api && api.swap === true && typeof api.isOpen === 'function' && api.isOpen());
  });
  const paint = () => {
    rows.forEach(function (r) {
      let on = false;
      if (r.it.kind === 'drawer') {
        const api = apiOf(r.it.target);
        on = !!(api && typeof api.isOpen === 'function' && api.isOpen());
      } else if (r.it.kind === 'base') {
        on = !anySwapOpen();
      }
      r.btn.classList.toggle('is-on', on);
      r.btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  };
  items.forEach(function (it) {
    const btn = el('button', 'code-rail-btn');
    btn.type = 'button';
    if (withLabel && it.label) btn.classList.add('with-label');
    const label = it.title || it.label || String(it.target || '');
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.setAttribute('aria-pressed', 'false');
    // 图标只从本地 Lucide 图标库取（renderer\assets\icons\*.svg，见 scripts\icon-library.mjs）；
    // 没有图库时退回文字，至少不出现空白按钮（正常壳里 scene-icons.js 一定先加载）。
    const lib = window.WB_SCENE_ICONS;
    if (it.icon && lib && typeof lib.dir === 'string') {
      const img = el('img', 'code-rail-ic');
      img.src = lib.dir + String(it.icon) + '.svg';
      img.alt = '';
      img.width = 20;
      img.height = 20;
      img.draggable = false;
      // 图标名不在库里时 <img> 会加载失败 —— 退回首字，别留一个空白按钮
      img.addEventListener('error', function () {
        try { img.remove(); } catch (e) { wbWarn(e); }
        if (!btn.querySelector('.code-rail-fallback')) {
          btn.insertBefore(el('span', 'code-rail-fallback', (it.label || '?').slice(0, 1)), btn.firstChild);
        }
      });
      btn.appendChild(img);
    } else {
      btn.appendChild(el('span', 'code-rail-fallback', (it.label || '?').slice(0, 1)));
    }
    if (withLabel && it.label) btn.appendChild(el('span', 'code-rail-label', it.label));
    btn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      if (it.kind === 'drawer') {
        const api = apiOf(it.target);
        if (api && typeof api.toggle === 'function') api.toggle();
        else if (api && typeof api.open === 'function') api.open();
      } else if (it.kind === 'base') {
        const api = it.close ? apiOf(it.close) : null;
        if (api && typeof api.close === 'function') api.close();
      } else if (it.kind === 'call') {
        // 工具栏直接调一个弹窗：open 写 window 函数名，或 scene-cfg:<场景>[:<项>] 路由
        const fn = window.__cfgCall ? window.__cfgCall(it.open) : null;
        if (typeof fn === 'function') {
          try { Promise.resolve(fn()).catch(function (e) { wbWarn(e); }); }
          catch (e) { wbWarn(e); }
        }
      }
      paint();
    });
    body.appendChild(btn);
    rows.push({ it: it, btn: btn });
  });
  const onChange = function () { paint(); };
  document.addEventListener('kun-drawer-change', onChange);
  paint();
  return function () {
    try { document.removeEventListener('kun-drawer-change', onChange); } catch (e) { wbWarn(e); }
  };
};

renderers['search'] = (body, meta, head) => {
  body.classList.add('srch-panel');
  if (head) {
    head.classList.add('srch-head');
    // 浮层关闭按钮会挂到 .file-head-acts；这里先建好，别让 ✕ 被副标题挤到第三排
    const headActs = el('div', 'file-head-acts srch-head-acts');
    const kbd = el('span', 'srch-head-k', meta.shortcut || 'Ctrl+Shift+F');
    kbd.title = '随时按这个组合键打开搜索';
    headActs.appendChild(kbd);
    const titleEl = head.querySelector('.panel-title');
    if (titleEl) head.insertBefore(headActs, titleEl.nextSibling);
    else head.appendChild(headActs);
  }
  const F = window.app && window.app.file;
  let disposed = false;
  let root = '';
  let project = '';
  let busy = false;
  let queued = false;
  let token = 0;
  let debounceTimer = 0;
  let lastQuery = '';
  let lastCase = false;
  let manualRoot = false;   // true = 用户手选了目录（不是当前项目根）
  let pickBusy = false;

  const toast = (msg, bad) => {
    try {
      if (window.__tbsToast) window.__tbsToast(String(msg || ''), !!bad, bad ? 8000 : 3500);
    } catch (e) { wbWarn(e); }
  };

  // ---- 顶部：输入 + 搜索 + 大小写 + 范围 ----
  const top = el('div', 'srch-top');
  const row = el('div', 'srch-row');
  const input = el('input', 'srch-input');
  input.type = 'search';
  input.placeholder = '搜索项目文件内容…';
  input.setAttribute('data-drawer-autofocus', '1');
  input.setAttribute('aria-label', '全局搜索关键字');
  const searchBtn = el('button', 'file-refresh srch-go', '搜索');
  searchBtn.type = 'button';
  searchBtn.title = '在当前项目里搜索（回车同效）';
  const caseBtn = el('button', 'file-refresh srch-case', 'Aa');
  caseBtn.type = 'button';
  caseBtn.setAttribute('aria-pressed', 'false');
  caseBtn.title = '不区分大小写（点一下改为区分大小写）';
  row.appendChild(input);
  row.appendChild(searchBtn);
  row.appendChild(caseBtn);
  top.appendChild(row);
  // 搜索范围：默认当前项目根；可手动选一个具体目录（不影响项目绑定），再一键回到项目。
  const scopeRow = el('div', 'srch-scope-row');
  const scopeEl = el('div', 'srch-scope', '正在读取当前项目…');
  scopeEl.title = '当前项目根；点「选目录」可临时换一个目录';
  scopeEl.tabIndex = 0;
  scopeEl.setAttribute('role', 'button');
  const pickBtn = el('button', 'file-refresh srch-scope-btn', '选目录');
  pickBtn.type = 'button';
  pickBtn.title = '手动选一个目录作为搜索范围（只影响搜索，不改当前项目）';
  const resetBtn = el('button', 'file-refresh srch-scope-btn', '回到项目');
  resetBtn.type = 'button';
  resetBtn.title = '恢复搜索当前项目目录';
  resetBtn.style.display = 'none';
  scopeRow.appendChild(scopeEl);
  scopeRow.appendChild(pickBtn);
  scopeRow.appendChild(resetBtn);
  top.appendChild(scopeRow);
  body.appendChild(top);

  const hintEl = el('div', 'srch-hint', '输入关键字回车搜索 · Ctrl+Shift+F 可随时打开 · 双击结果在预览面板打开并定位到行');
  body.appendChild(hintEl);
  const resultsEl = el('div', 'srch-results');
  resultsEl.tabIndex = 0;
  body.appendChild(resultsEl);
  const footEl = el('div', 'srch-foot', '');
  body.appendChild(footEl);

  function updateButtons() {
    input.disabled = !root;
    searchBtn.disabled = busy || !root;
    caseBtn.disabled = busy || !root;
  }
  function setBusy(on) {
    busy = !!on;
    searchBtn.textContent = busy ? '搜索中…' : '搜索';
    input.classList.toggle('is-busy', busy);
    updateButtons();
  }
  function setFoot(res) {
    footEl.textContent = '';
    if (!res) return;
    if (!res.ok) { footEl.textContent = '搜索失败'; return; }
    const bits = [];
    if (res.truncated) bits.push('结果已截断');
    bits.push((res.filesMatched || 0) + ' 个文件 / ' + (res.matches || 0) + ' 处命中');
    bits.push(res.engine === 'git' ? 'git 索引' : '目录扫描');
    if (res.ms != null) bits.push(res.ms + ' ms');
    if (res.skippedLarge) bits.push('跳过 ' + res.skippedLarge + ' 个大文件');
    if (res.skippedBinary) bits.push('跳过 ' + res.skippedBinary + ' 个二进制');
    footEl.textContent = bits.join(' · ');
  }

  function showDefault() {
    resultsEl.innerHTML = '';
    const where = manualRoot ? '所选目录' : '当前项目';
    const box = el('div', 'srch-empty');
    box.appendChild(el('div', 'srch-empty-ic', '🔍'));
    box.appendChild(el('div', 'srch-empty-t', '搜索' + where + '的文件内容'));
    box.appendChild(el('div', 'srch-empty-s', '输入函数名 / 变量名 / 中文注释，回车开始；也可以直接双击结果跳到文件。'));
    box.appendChild(el('div', 'srch-empty-s srch-dim', 'git 仓库按 .gitignore 排除；通用跳过 node_modules / dist / 锁文件 / 二进制 / 大于 1.5 MB 的文件。'));
    resultsEl.appendChild(box);
  }
  function showNoProject() {
    resultsEl.innerHTML = '';
    const box = el('div', 'srch-empty');
    box.appendChild(el('div', 'srch-empty-ic', '📁'));
    box.appendChild(el('div', 'srch-empty-t', '还没有当前项目'));
    box.appendChild(el('div', 'srch-empty-s', '点上面的「选目录」可以直接搜任意目录；或在「AI·项目」标题栏点「项目」接入一个项目。'));
    box.appendChild(el('div', 'srch-empty-s srch-dim', '点范围条会重新读取当前项目；文件面板跟项目用的是同一个根。'));
    resultsEl.appendChild(box);
  }
  function showError(msg, extra) {
    resultsEl.innerHTML = '';
    const box = el('div', 'srch-empty');
    box.appendChild(el('div', 'srch-empty-ic', '⚠️'));
    box.appendChild(el('div', 'srch-empty-t', '搜索没完成'));
    box.appendChild(el('div', 'srch-empty-s', String(msg || '未知错误')));
    if (extra) box.appendChild(el('div', 'srch-empty-s srch-dim', extra));
    resultsEl.appendChild(box);
  }
  function showLoading(q) {
    resultsEl.innerHTML = '';
    const box = el('div', 'srch-empty');
    box.appendChild(el('div', 'srch-empty-ic', '⏳'));
    box.appendChild(el('div', 'srch-empty-t', '正在搜索「' + q + '」…'));
    box.appendChild(el('div', 'srch-empty-s srch-dim', '大仓库最多等 8 秒；结果会按文件分组列出来。'));
    resultsEl.appendChild(box);
  }

  function dirOf(rel) {
    const s = String(rel || '').replace(/\\/g, '/');
    const at = s.lastIndexOf('/');
    return at >= 0 ? s.slice(0, at) : '';
  }
  function baseName(p) {
    const s = String(p || '').replace(/\\/g, '/');
    const at = s.lastIndexOf('/');
    return at >= 0 ? s.slice(at + 1) : s;
  }
  // 结果里的文件类型标记：徽标文字 + 分类色（颜色走 --ft-* 设计令牌，浅色主题自动换深色值）。
  //   key 只决定颜色，label 尽量保留原始扩展名，避免把 .scss 全标成 CSS 之类看不出区别。
  function fileKind(name) {
    const low = String(name || '').toLowerCase();
    const base = baseName(low);
    const dot = base.lastIndexOf('.');
    const ext = dot > 0 ? base.slice(dot + 1) : '';
    const M = {
      js: ['js', 'JS', 'JavaScript'], jsx: ['js', 'JSX', 'JavaScript JSX'], mjs: ['js', 'MJS', 'JavaScript 模块'], cjs: ['js', 'CJS', 'CommonJS'],
      ts: ['ts', 'TS', 'TypeScript'], tsx: ['ts', 'TSX', 'TypeScript JSX'], mts: ['ts', 'MTS', 'TypeScript 模块'], cts: ['ts', 'CTS', 'CommonJS TypeScript'],
      vue: ['vue', 'VUE', 'Vue 组件'],
      html: ['html', 'HTML', 'HTML'], htm: ['html', 'HTM', 'HTML'], xml: ['html', 'XML', 'XML'],
      css: ['css', 'CSS', 'CSS 样式'], scss: ['css', 'SCSS', 'SCSS 样式'], sass: ['css', 'SASS', 'Sass 样式'], less: ['css', 'LESS', 'Less 样式'],
      json: ['json', 'JSON', 'JSON 数据'], jsonc: ['json', 'JSONC', 'JSON with Comments'], json5: ['json', 'JSON5', 'JSON5 数据'],
      yaml: ['config', 'YAML', 'YAML 配置'], yml: ['config', 'YML', 'YAML 配置'], toml: ['config', 'TOML', 'TOML 配置'],
      ini: ['config', 'INI', 'INI 配置'], env: ['config', 'ENV', '环境变量文件'], conf: ['config', 'CONF', '配置文件'],
      cfg: ['config', 'CFG', '配置文件'], properties: ['config', 'PROP', 'Properties 配置'],
      md: ['doc', 'MD', 'Markdown 文档'], markdown: ['doc', 'MD', 'Markdown 文档'], mdx: ['doc', 'MDX', 'MDX 文档'],
      txt: ['doc', 'TXT', '纯文本'], log: ['doc', 'LOG', '日志'], pdf: ['doc', 'PDF', 'PDF 文档'],
      doc: ['doc', 'DOC', 'Word 文档'], docx: ['doc', 'DOCX', 'Word 文档'],
      csv: ['doc', 'CSV', 'CSV 表格'], xls: ['doc', 'XLS', 'Excel 表格'], xlsx: ['doc', 'XLSX', 'Excel 表格'],
      ppt: ['doc', 'PPT', 'PowerPoint'], pptx: ['doc', 'PPTX', 'PowerPoint'],
      py: ['py', 'PY', 'Python'],
      java: ['backend', 'JAVA', 'Java'], kt: ['backend', 'KT', 'Kotlin'], kts: ['backend', 'KTS', 'Kotlin 脚本'],
      go: ['backend', 'GO', 'Go'], rs: ['backend', 'RS', 'Rust'],
      c: ['backend', 'C', 'C 语言'], cc: ['backend', 'CC', 'C++'], cpp: ['backend', 'CPP', 'C++'], cxx: ['backend', 'CXX', 'C++'],
      h: ['backend', 'H', 'C/C++ 头文件'], hpp: ['backend', 'HPP', 'C++ 头文件'], cs: ['backend', 'CS', 'C#'],
      rb: ['backend', 'RB', 'Ruby'], php: ['backend', 'PHP', 'PHP'], swift: ['backend', 'SWIFT', 'Swift'], dart: ['backend', 'DART', 'Dart'],
      sql: ['sql', 'SQL', 'SQL'],
      sh: ['shell', 'SH', 'Shell 脚本'], bash: ['shell', 'BASH', 'Bash 脚本'], zsh: ['shell', 'ZSH', 'Zsh 脚本'],
      ps1: ['shell', 'PS1', 'PowerShell 脚本'], bat: ['shell', 'BAT', '批处理脚本'], cmd: ['shell', 'CMD', '批处理脚本'],
      png: ['media', 'PNG', 'PNG 图片'], jpg: ['media', 'JPG', 'JPEG 图片'], jpeg: ['media', 'JPG', 'JPEG 图片'], gif: ['media', 'GIF', 'GIF 图片'],
      webp: ['media', 'WEBP', 'WebP 图片'], bmp: ['media', 'BMP', 'BMP 图片'], ico: ['media', 'ICO', '图标'], svg: ['media', 'SVG', 'SVG 矢量图'],
      mp4: ['media', 'MP4', '视频'], mov: ['media', 'MOV', '视频'], mkv: ['media', 'MKV', '视频'], webm: ['media', 'WEBM', '视频'],
      avi: ['media', 'AVI', '视频'], flv: ['media', 'FLV', '视频'], wmv: ['media', 'WMV', '视频'], mpeg: ['media', 'MPEG', '视频'],
      mpg: ['media', 'MPG', '视频'], m4v: ['media', 'M4V', '视频'],
      zip: ['other', 'ZIP', '压缩包'], rar: ['other', 'RAR', '压缩包'], '7z': ['other', '7Z', '压缩包'],
      tar: ['other', 'TAR', '归档包'], gz: ['other', 'GZ', '压缩包'], lock: ['other', 'LOCK', '锁文件']
    };
    if (base === 'dockerfile' || base.indexOf('dockerfile.') === 0) return { key: 'config', label: 'DOCK', title: 'Dockerfile 配置' };
    if (base === 'makefile') return { key: 'config', label: 'MAKE', title: 'Makefile' };
    if (base === '.gitignore' || base === '.gitattributes') return { key: 'config', label: 'GIT', title: 'Git 配置' };
    const hit = M[ext];
    if (hit) return { key: hit[0], label: hit[1], title: hit[2] };
    if (ext) {
      const label = ext.length > 5 ? ext.slice(0, 5) : ext;
      return { key: 'other', label: label.toUpperCase(), title: label.toUpperCase() + ' 文件' };
    }
    return { key: 'other', label: 'FILE', title: '无扩展名文件' };
  }
  function paintText(node, text, query, caseSensitive) {
    node.textContent = '';
    const raw = String(text == null ? '' : text);
    const q = String(query || '');
    if (!q) { node.textContent = raw; return; }
    const hay = caseSensitive ? raw : raw.toLowerCase();
    const needle = caseSensitive ? q : q.toLowerCase();
    let pos = 0;
    let guard = 0;
    while (pos < raw.length && needle && guard++ < 80) {
      const at = hay.indexOf(needle, pos);
      if (at < 0) break;
      if (at > pos) node.appendChild(document.createTextNode(raw.slice(pos, at)));
      const mark = document.createElement('mark');
      mark.className = 'srch-mark';
      mark.textContent = raw.slice(at, at + q.length);
      node.appendChild(mark);
      pos = at + q.length;
    }
    if (pos < raw.length) node.appendChild(document.createTextNode(raw.slice(pos)));
  }

  function openHit(full, line) {
    const views = window.__kunViews || {};
    let vp = views[meta.viewPanel] || views['cd-view'] || null;
    if (!vp) {
      const keys = Object.keys(views);
      for (let i = 0; i < keys.length; i++) {
        if (views[keys[i]] && typeof views[keys[i]].show === 'function') { vp = views[keys[i]]; break; }
      }
    }
    if (!vp || typeof vp.show !== 'function') {
      toast('预览面板还没加载：等场景加载完再点一次', true);
      return;
    }
    const ln = Math.max(1, Number(line) || 1);
    try { vp.show({ path: full, line: ln, query: lastQuery, title: baseName(full) }); }
    catch (e) { toast('打开预览失败：' + ((e && e.message) || e), true); return; }
    // 同时让文件面板翻到父目录并选中该文件（看得见"文件在哪"；失败不影响预览）
    try {
      const fp = window.__kunFiles && window.__kunFiles[meta.filesPanel || 'cd-files'];
      if (fp && typeof fp.locate === 'function') fp.locate(full);
    } catch (e) { wbWarn(e); }
    // 命中已打开并定位 ⇒ 关掉搜索弹窗，把预览让出来（否则弹窗遮住刚跳到的代码）
    try {
      const dr = window.__kunDrawers && window.__kunDrawers[meta.id || 'cd-search'];
      if (dr && typeof dr.close === 'function') dr.close();
    } catch (e) { wbWarn(e); }
    toast('已打开：' + baseName(full) + ' · 第 ' + ln + ' 行');
  }

  function renderResults(res) {
    resultsEl.innerHTML = '';
    const files = res.files || [];
    if (!files.length) {
      const box = el('div', 'srch-empty');
      box.appendChild(el('div', 'srch-empty-ic', '🫥'));
      box.appendChild(el('div', 'srch-empty-t', '没找到「' + res.query + '」'));
      box.appendChild(el('div', 'srch-empty-s', '试试更短的关键字，或确认这个项目里确实有这段内容。'));
      resultsEl.appendChild(box);
      setFoot(res);
      return;
    }
    const sum = el('div', 'srch-sum');
    sum.appendChild(el('span', 'srch-sum-t', (res.filesMatched || files.length) + ' 个文件 · ' + (res.matches || 0) + ' 处命中'));
    if (res.truncated) sum.appendChild(el('span', 'srch-sum-w', '已截断'));
    resultsEl.appendChild(sum);

    files.forEach((f) => {
      const kind = fileKind(f.name);
      const group = el('div', 'srch-file srch-ft-' + kind.key);
      const hd = el('div', 'srch-filehd');
      hd.title = f.path + '\n类型：' + kind.title + '\n双击打开第一处命中';
      const badge = el('span', 'srch-ft', kind.label);
      badge.title = kind.title;
      const name = el('span', 'srch-fname', f.name);
      const dir = el('span', 'srch-fdir', dirOf(f.rel) || '（项目根）');
      const cnt = el('span', 'srch-fcnt', (f.matches.length >= (res.perFileLimit || 25) ? (f.matches.length + '+ 处') : (f.matches.length + ' 处')));
      hd.appendChild(badge); hd.appendChild(name); hd.appendChild(dir); hd.appendChild(cnt);
      hd.addEventListener('dblclick', function (ev) {
        ev.preventDefault();
        if (f.matches[0]) openHit(f.path, f.matches[0].line);
      });
      group.appendChild(hd);
      const hits = el('div', 'srch-hits');
      f.matches.forEach((m) => {
        const hit = el('div', 'srch-hit');
        hit.tabIndex = 0;
        hit.title = f.path + ':' + m.line + '\n双击打开并定位到这一行';
        const ln = el('span', 'srch-ln', String(m.line));
        const tx = el('span', 'srch-tx');
        paintText(tx, m.text || '', lastQuery, lastCase);
        hit.appendChild(ln); hit.appendChild(tx);
        hit.addEventListener('click', function () {
          Array.prototype.forEach.call(resultsEl.querySelectorAll('.srch-hit.sel'), (x) => x.classList.remove('sel'));
          hit.classList.add('sel');
        });
        hit.addEventListener('dblclick', function (ev) {
          ev.preventDefault();
          openHit(f.path, m.line);
        });
        hit.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter') { ev.preventDefault(); openHit(f.path, m.line); }
        });
        hits.appendChild(hit);
      });
      group.appendChild(hits);
      resultsEl.appendChild(group);
    });
    setFoot(res);
  }

  function runSearch(force) {
    const q = input.value.trim();
    if (!q) {
      token++;
      showDefault();
      setFoot(null);
      if (queued) queued = false;
      return;
    }
    if (!force && q.length < 2) return;
    if (busy) { queued = true; return; }
    if (!root) {
      showNoProject();
      return;
    }
    if (!F || typeof F.search !== 'function') {
      showError('搜索接口还没加载：主进程 / 预加载是旧版', '重启一次工作台后可用（全局搜索是新增 IPC）。');
      toast('全局搜索要重启一次工作台才生效', true);
      return;
    }
    const my = ++token;
    const cs = caseBtn.classList.contains('is-on');
    lastQuery = q;
    lastCase = cs;
    queued = false;
    setBusy(true);
    showLoading(q);
    Promise.resolve(F.search(root, q, { caseSensitive: cs })).then((res) => {
      if (disposed) return;
      if (my !== token) { setBusy(false); if (queued) { queued = false; runSearch(true); } return; }
      setBusy(false);
      if (!res || !res.ok) {
        showError((res && res.err) || '搜索失败');
        setFoot(null);
        toast((res && res.err) || '搜索失败', true);
        return;
      }
      renderResults(res);
      if (queued) { queued = false; runSearch(true); }
    }).catch((e) => {
      if (disposed) return;
      if (my !== token) { setBusy(false); return; }
      setBusy(false);
      showError('搜索失败：' + ((e && e.message) || e));
      setFoot(null);
      toast('搜索失败：' + ((e && e.message) || e), true);
    });
  }

  function applyRoot(nr, name, manual) {
    const next = String(nr || '');
    const wasManual = manualRoot;
    const changed = next !== root;
    root = next;
    project = String(name || '');
    manualRoot = !!manual && !!root;
    resetBtn.style.display = manualRoot ? '' : 'none';
    if (changed) {
      token++;
      lastQuery = '';
      resultsEl.innerHTML = '';
      setFoot(null);
      if (root) showDefault(); else showNoProject();
    } else if (wasManual !== manualRoot) {
      showDefault();
    }
    scopeEl.textContent = root
      ? (manualRoot ? '目录（手选）：' + root : '项目：' + (project ? project + ' · ' : '') + root)
      : '没有当前项目（点这里重读）';
    input.placeholder = manualRoot ? '搜索手选目录的文件内容…' : '搜索项目文件内容…';
    scopeEl.title = !root
      ? '没有当前项目；点一下重新读取，或在 AI·项目 标题栏接入目录'
      : (manualRoot ? '手动选择的搜索目录；点「回到项目」恢复' : '当前项目根；点「选目录」可临时换一个目录');
    updateButtons();
    if ((changed || wasManual !== manualRoot) && root) {
      setTimeout(function () {
        if (disposed || !root) return;
        try { input.focus(); } catch (e) { wbWarn(e); }
      }, 30);
    }
  }

  function rerunIfQuery() {
    if (!input.value.trim()) return;
    clearTimeout(debounceTimer);
    setTimeout(function () { if (!disposed) runSearch(true); }, 0);
  }

  function refreshScope() {
    manualRoot = false;
    resetBtn.style.display = 'none';
    if (meta.root) {
      applyRoot(meta.root, meta.projectName || '');
      rerunIfQuery();
      return;
    }
    scopeEl.textContent = '正在读取当前项目…';
    if (!window.app || typeof window.app.sceneProjects !== 'function') {
      applyRoot('', '');
      showError('项目接口还没加载', '主进程 / 预加载是旧版，重启一次工作台。');
      return;
    }
    Promise.resolve(window.app.sceneProjects(meta.scenario || '', '')).then((r) => {
      if (disposed) return;
      const cur = r && r.ok && r.current;
      if (!cur || !cur.root) { applyRoot('', ''); showNoProject(); return; }
      applyRoot(cur.root, cur.name || '');
      rerunIfQuery();
    }).catch((e) => {
      if (disposed) return;
      applyRoot('', '');
      showError('读取当前项目失败：' + ((e && e.message) || e));
    });
  }

  // Esc 交给抽屉统一收；这里只处理回车 / 输入即搜 / 大小写 / 范围重读
  input.addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      clearTimeout(debounceTimer);
      runSearch(true);
    }
  });
  input.addEventListener('input', function () {
    clearTimeout(debounceTimer);
    const q = input.value.trim();
    if (!q) { runSearch(false); return; }
    if (q.length < 2) return;
    debounceTimer = setTimeout(function () { runSearch(false); }, 450);
  });
  searchBtn.addEventListener('click', function (ev) { ev.preventDefault(); clearTimeout(debounceTimer); runSearch(true); });
  caseBtn.addEventListener('click', function (ev) {
    ev.preventDefault();
    const on = !caseBtn.classList.contains('is-on');
    caseBtn.classList.toggle('is-on', on);
    caseBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    caseBtn.title = on ? '区分大小写（点一下改为不区分）' : '不区分大小写（点一下改为区分）';
    if (input.value.trim()) { clearTimeout(debounceTimer); runSearch(true); }
  });
  scopeEl.addEventListener('click', function () { if (!manualRoot) refreshScope(); });
  scopeEl.addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); if (!manualRoot) refreshScope(); }
  });
  pickBtn.addEventListener('click', function (ev) {
    ev.preventDefault();
    if (pickBusy) return;
    const PA = window.app;
    if (!PA || typeof PA.pickFolder !== 'function') {
      toast('这个壳还没有「选目录」接口，重启一次工作台后可用', true);
      return;
    }
    pickBusy = true;
    pickBtn.disabled = true;
    pickBtn.textContent = '选择中…';
    Promise.resolve(PA.pickFolder({ title: '选择全局搜索范围（文件夹）', buttonLabel: '搜这个目录' })).then(function (picked) {
      if (disposed) return;
      if (!picked) return;                       // 用户取消：保持当前范围
      applyRoot(picked, '', true);
      if (input.value.trim()) rerunIfQuery(); else showDefault();
      try { input.focus(); } catch (e) { wbWarn(e); }
    }).catch(function (e) {
      if (disposed) return;
      toast('选目录失败：' + ((e && e.message) || e), true);
    }).then(function () {
      if (disposed) return;
      pickBusy = false;
      pickBtn.disabled = false;
      pickBtn.textContent = '选目录';
    });
  });
  resetBtn.addEventListener('click', function (ev) {
    ev.preventDefault();
    refreshScope();
  });

  // 每次抽屉打开：项目可能换过，重新读一次；但用户手选的目录保持不动（要回项目走「回到项目」）。
  const wrapEl = body.closest ? body.closest('.panel-drawer') : null;
  if (wrapEl) wrapEl.addEventListener('drawer-open', function () {
    if (!disposed && !manualRoot) refreshScope();
  });

  refreshScope();

  return () => {
    disposed = true;
    token++;
    clearTimeout(debounceTimer);
  };
};
/* ==================================================================
   工作台控制台 · 找功能（type = "feature-find"）
   一个框搜全部 28 项：不用先知道「它在哪一组」，搜到就跳过去。
   默认先给「日常」那几项（每天真会用的），空框时也算个入口。
   ================================================================== */

renderers['feature-find'] = (body, meta, head) => {
  const A = window.app && window.app.feature;
  body.classList.add('ft-body');
  let disposed = false;

  if (!A || typeof A.list !== 'function') {
    body.appendChild(el('div', 'ft-empty', '这个宿主没有功能台（preload 还是旧的）—— 重启一次工作台。'));
    return () => {};
  }

  const note = el('span', 'ft-note', '读取中…');
  if (head) {
    head.classList.add('file-head');
    const acts = el('div', 'file-head-acts');
    const rl = el('button', 'file-refresh', '↻');
    rl.title = '重读功能清单（只读）';
    rl.addEventListener('click', (ev) => { ev.stopPropagation(); load(); });
    acts.appendChild(note); acts.appendChild(rl); head.appendChild(acts);
  }

  const bar = el('div', 'ft-bar');
  const search = el('input', 'ft-search');
  search.placeholder = '要干什么？搜功能 / 用途 / 脚本 / 按钮…（例：用量、索引、出包）';
  bar.appendChild(search);
  body.appendChild(bar);
  const box = el('div', 'ft-triage');
  body.appendChild(box);

  let flat = [];

  function jumpTo(card, name) {
    if (!card) {
      if (window.__tbsToast) window.__tbsToast('「' + name + '」那张卡还没渲染出来（面板被关掉了？）', true, 8000);
      return;
    }
    const hidden = card.style.display === 'none';
    if (hidden) {
      if (window.__tbsToast) window.__tbsToast('「' + name + '」在「' + (card.dataset.group || '别的') + '」那块板里，属低频项：先去那块点「展开低频项」。', true, 8000);
      return;
    }
    try { card.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { card.scrollIntoView(); }
    card.classList.add('ft-flash');
    setTimeout(() => { card.classList.remove('ft-flash'); }, 1600);
  }

  function render() {
    const q = (search.value || '').trim().toLowerCase();
    box.innerHTML = '';
    let list;
    if (!q) {
      list = flat.filter((x) => x.f.freq === 'daily');
      box.appendChild(el('div', 'ft-grp-p', '空着就是「日常」那 ' + list.length + ' 项（每天真会用的）；想看别的直接搜。'));
    } else {
      list = flat.filter((x) => x.q.indexOf(q) >= 0);
      if (!list.length) { box.appendChild(el('div', 'ft-empty', '没有匹配的功能。换个词试试：脚本名、按钮名也算关键词。')); note.textContent = '0 项'; return; }
    }
    list.forEach((x) => {
      const f = x.f;
      const row = el('div', 'ft-tr');
      const left = el('div', 'ft-tr-l');
      const s = el('div', 'ft-tr-s', f.name);
      if (f.freq === 'daily') s.appendChild(el('span', 'ft-tag daily', '日常'));
      left.appendChild(s);
      left.appendChild(el('div', 'ft-tr-t', x.g + ' · ' + (f.plain || '').slice(0, 60) + ((f.plain || '').length > 60 ? '…' : '')));
      row.appendChild(left);
      const right = el('div', 'ft-tr-r');
      right.appendChild(el('div', 'ft-tr-f', f.actions.length + ' 个动作'));
      const go = el('button', 'ft-btn ft-btn-g', '去这张卡');
      go.type = 'button';
      go.addEventListener('click', (ev) => { ev.stopPropagation(); jumpTo(document.querySelector('.ft-card[data-fid="' + f.id + '"]'), f.name); });
      right.appendChild(go);
      row.appendChild(right);
      box.appendChild(row);
    });
    note.textContent = list.length + ' 项';
  }

  function load() {
    note.textContent = '读取中…';
    Promise.resolve(A.list()).then((desk) => {
      if (disposed) return;
      flat = [];
      ((desk && desk.groups) || []).forEach((g) => {
        (g.features || []).forEach((f) => {
          flat.push({
            f: f, g: g.title,
            q: (f.name + ' ' + (f.plain || '') + ' ' + f.script + ' ' + (f.actions || []).map((a) => a.label).join(' ')).toLowerCase(),
          });
        });
      });
      render();
    }).catch((e) => {
      wbWarn(e, 'feature.find');
      box.innerHTML = '';
      box.appendChild(el('div', 'ft-empty', '读不到功能清单：' + ((e && e.message) || e)));
      note.textContent = '失败';
    });
  }

  search.addEventListener('input', render);
  load();
  return () => { disposed = true; };
};/* ==================================================================
   feature-recent · 最近操作（2026-11-14 第四轮）
   读 list().recent，按时间倒序排 10 条「哪个功能 · 哪个动作 · 成没成 · 多久前」。
   不新增 IPC：时间线直接来自 功能台.json 的 last（每次跑完都写，关掉面板也在）。
   点一行 → 去那张卡；失败的那条顺手把原因带出来（省得再点一次才知道错在哪）。
   ================================================================== */

renderers['feature-recent'] = (body, meta, head) => {
  const A = window.app && window.app.feature;
  body.classList.add('ft-body');
  let disposed = false;

  if (!A || typeof A.list !== 'function') {
    body.appendChild(el('div', 'ft-empty', '这个宿主没有功能台（preload 还是旧的）—— 重启一次工作台。'));
    return () => {};
  }

  function ago(sec) {
    const s = Number(sec) || 0;
    if (!s) return '—';
    const d = Math.max(0, Math.floor(Date.now() / 1000) - s);
    if (d < 60) return '刚刚';
    if (d < 3600) return Math.floor(d / 60) + ' 分钟前';
    if (d < 86400) return Math.floor(d / 3600) + ' 小时前';
    return Math.floor(d / 86400) + ' 天前';
  }

  const note = el('span', 'ft-note', '读取中…');
  if (head) {
    head.classList.add('file-head');
    const acts = el('div', 'file-head-acts');
    const rl = el('button', 'file-refresh', '↻');
    rl.title = '重读最近操作（只读）';
    rl.addEventListener('click', (ev) => { ev.stopPropagation(); load(); });
    acts.appendChild(note); acts.appendChild(rl); head.appendChild(acts);
  }

  const box = el('div', 'ft-triage');
  const foot = el('div', 'ft-foot');
  body.appendChild(box);
  body.appendChild(foot);

  function goCard(id, name) {
    const card = document.querySelector('.ft-card[data-fid="' + id + '"]');
    if (!card) {
      if (window.__tbsToast) window.__tbsToast('「' + name + '」的卡不在当前视图 —— 用「找功能」搜一下。', false, 6000);
      return;
    }
    if (card.style.display === 'none') {
      if (window.__tbsToast) window.__tbsToast('「' + name + '」是低频项、被折叠了：先去「' + (card.dataset.group || '所属') + '」那块点展开。', false, 7000);
      return;
    }
    try { card.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { card.scrollIntoView(); }
    card.classList.add('ft-flash');
    setTimeout(() => { card.classList.remove('ft-flash'); }, 1600);
  }

  function load() {
    note.textContent = '读取中…';
    Promise.resolve(A.list()).then((desk) => {
      if (disposed) return;
      const rows = (desk && desk.recent) || [];
      box.innerHTML = '';
      if (!rows.length) {
        box.appendChild(el('div', 'ft-empty', '这几天还没点过任何功能。随便找一张卡点一次，这里就会按时间记下来。'));
        note.textContent = '0 条';
        return;
      }
      rows.forEach((r) => {
        const row = el('div', 'ft-tr');
        const left = el('div', 'ft-tr-l');
        const s = el('div', 'ft-tr-s', r.feature);
        s.appendChild(el('span', 'ft-tag ' + (r.ok ? 'ok' : 'err'), r.ok ? '成' : '没成'));
        left.appendChild(s);
        const t = el('div', 'ft-tr-t',
          r.action + ' · ' + ago(r.at) + (r.hits ? (' · 共点过 ' + r.hits + ' 次') : '')
          + (r.ok ? '' : (' · 原因：' + String(r.reason || '看输出').slice(0, 90))));
        left.appendChild(t);
        row.appendChild(left);
        const right = el('div', 'ft-tr-r');
        const b = el('button', 'ft-btn ft-btn-g', '去这张卡');
        b.type = 'button';
        b.addEventListener('click', (ev) => { ev.stopPropagation(); goCard(r.id, r.feature); });
        right.appendChild(b);
        row.appendChild(right);
        box.appendChild(row);
      });
      note.textContent = rows.length + ' 条';
      foot.textContent = '按时间倒序，最多 10 条（来源：外壳\data\功能台.json 的 last，每次跑完就写一次）。';
    }).catch((e) => {
      wbWarn(e, 'feature.recent');
      box.innerHTML = '';
      box.appendChild(el('div', 'ft-empty', '读不到最近操作：' + ((e && e.message) || e)));
      note.textContent = '失败';
    });
  }

  load();
  return () => { disposed = true; };
};

/* ══════════════════════════════════════════════════════════════════
   记忆 · 待复核（type = "mem-review"，右侧抽屉，2026-11-26）
   体检自动归档的证据失效条目都进 memory/_待复核.md，这里逐条人审：
   保持归档（确认过时）/ 恢复（移回原目录，失效证据剔掉或写 no_evidence）/ 打开。
   数据与写操作都走 工具\memory.mjs 待复核（同一条 IPC），渲染层不拼逻辑。
   ══════════════════════════════════════════════════════════════════ */

// ── feature-triage（症状清单；2026-11-27 追加，本组最后一个）──────────
renderers['feature-triage'] = (body, meta, head) => {
  const A = window.app && window.app.feature;
  body.classList.add('ft-body');
  let disposed = false;

  if (!A || typeof A.list !== 'function') {
    body.appendChild(el('div', 'ft-empty', '这个宿主没有功能台（preload 还是旧的）—— 重启一次工作台。'));
    return () => {};
  }

  const note = el('span', 'ft-note', '读取中…');
  if (head) {
    head.classList.add('file-head');
    const acts = el('div', 'file-head-acts');
    const rl = el('button', 'file-refresh', '↻');
    rl.title = '重读症状表（只读）';
    rl.addEventListener('click', (ev) => { ev.stopPropagation(); load(); });
    acts.appendChild(note); acts.appendChild(rl); head.appendChild(acts);
  }

  const box = el('div', 'ft-triage');
  body.appendChild(box);

  // 1. 跳到对应的功能卡：卡片在别的面板里，靠 data-fid 找到，滚过去闪一下
  function jumpTo(fid, name) {
    const card = document.querySelector('.ft-card[data-fid="' + fid + '"]');
    if (!card) {
      if (window.__tbsToast) window.__tbsToast('「' + name + '」这张卡在别的面板里：去对应的功能板点它（有的组默认折叠了低频项）。', true, 8000);
      return;
    }
    try { card.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { card.scrollIntoView(); }
    card.classList.add('ft-flash');
    setTimeout(() => { card.classList.remove('ft-flash'); }, 1600);
  }

  function load() {
    note.textContent = '读取中…';
    Promise.resolve(A.list()).then((desk) => {
      if (disposed) return;
      box.innerHTML = '';
      const rows = (desk && desk.triage) || [];
      if (!rows.length) {
        box.appendChild(el('div', 'ft-empty', '没有症状表（后端没下发 triage）'));
        note.textContent = '空';
        return;
      }
      box.appendChild(el('div', 'ft-grp-p', '按「出什么症状」找，不用记功能名；点「去这张卡」只跳过去，不替你执行。'));
      rows.forEach((r) => {
        const row = el('div', 'ft-tr' + (r.ok ? '' : ' ft-tr-gone'));
        const left = el('div', 'ft-tr-l');
        left.appendChild(el('div', 'ft-tr-s', r.symptom));
        if (r.tip) left.appendChild(el('div', 'ft-tr-t', r.tip));
        row.appendChild(left);
        const right = el('div', 'ft-tr-r');
        right.appendChild(el('div', 'ft-tr-f', r.featureName + ' · ' + r.actionLabel));
        const go = el('button', 'ft-btn ft-btn-g', '去这张卡');
        go.type = 'button';
        go.addEventListener('click', (ev) => { ev.stopPropagation(); jumpTo(r.feature, r.featureName); });
        right.appendChild(go);
        row.appendChild(right);
        box.appendChild(row);
      });
      note.textContent = rows.length + ' 条症状';
    }).catch((e) => {
      wbWarn(e, 'feature.triage');
      box.innerHTML = '';
      box.appendChild(el('div', 'ft-empty', '读不到症状表：' + ((e && e.message) || e)));
      note.textContent = '失败';
    });
  }

  load();
  return () => { disposed = true; };
};
