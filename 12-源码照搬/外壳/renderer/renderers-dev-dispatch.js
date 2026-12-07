// 渲染分区 · dev-dispatch（2026-12-07 · 超线拆分）
//
// 本组面板：dispatch-board
// 从 renderers-dev.js 整段切出，块内实现一行未改；加载顺序见 index.html。
//
/* global el, panelPartition, renderers, soloHarnessPartition, wbWarn */
renderers['dispatch-board'] = (body, meta, head) => {
  const D = window.app && window.app.dispatch;
  body.classList.add('dg-body');
  let disposed = false, timer = null;

  const note = el('span', 'dg-note', '加载中…');
  if (head) {
    head.classList.add('file-head');
    const acts = el('div', 'file-head-acts');
    const newBtn = el('button', 'file-refresh', '＋ 派给项目');
    newBtn.title = '把一条任务交给另一个项目目录的会话（壳内起 dispatch.mjs，自带引擎 token）；干完回执回到这条会话';
    newBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (window.openDispatchNew) window.openDispatchNew();
      else if (window.__tbsToast) window.__tbsToast('派给项目入口没接上：重启一次工作台', true, 8000);
    });
    const scanBtn = el('button', 'file-refresh', '↻ 立即巡检');
    scanBtn.title = '马上扫一遍派发单（只读，不改单、不投消息）';
    scanBtn.addEventListener('click', (ev) => { ev.stopPropagation(); refresh(true); });
    // 审批级别没有独立设置页，就挂在桌宠设置的第 5 段；这里给一条文字入口，
    // 免得「待批准」里的人只看到批准按钮、找不到「为什么先问我」在哪改（2026-12-03 用户实报）。
    const apBtn = el('button', 'file-refresh', '审批设置');
    apBtn.title = '改「对外发消息 / 改代码」这些要不要先问我（打开桌宠设置 · 审批段）';
    apBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (window.openPetSettings) window.openPetSettings('ap');
      else if (window.__tbsToast) window.__tbsToast('审批设置入口没接上：重启一次工作台', true, 8000);
    });
    acts.appendChild(note);
    acts.appendChild(newBtn);
    acts.appendChild(apBtn);
    acts.appendChild(scanBtn);
    head.appendChild(acts);
  }

  // 0. 两个页签：派发台账（原样） / 工单（2026-12-03 · P0 只读影子层）
  let tab = 'dispatch';
  const tabs = el('div', 'dg-tabs');
  const tabD = el('button', 'dg-tab is-on', '派发台账');
  const tabT = el('button', 'dg-tab', '工单');
  tabD.type = 'button'; tabT.type = 'button';
  tabD.title = '原有的派发巡检：待批准 / 定时触发 / 超时未回执';
  tabT.title = '工单表：谁在拿、做到哪、换了几次手（P0 只记录，不投递）';
  tabs.appendChild(tabD); tabs.appendChild(tabT);
  const paneD = el('div', 'dg-pane');
  const paneT = el('div', 'dg-pane');
  paneT.style.display = 'none';
  body.appendChild(tabs); body.appendChild(paneD); body.appendChild(paneT);

  const counts = el('div', 'dg-counts');
  const appr = el('div', 'dg-appr');
  const timers = el('div', 'dg-timers');
  const list = el('div', 'dg-list');
  const foot = el('div', 'dg-foot');
  paneD.appendChild(appr);
  paneD.appendChild(timers);
  paneD.appendChild(counts);
  paneD.appendChild(list);
  paneD.appendChild(foot);

  // 1. 判定 → 徽标：文案短、颜色走令牌；完整原因进 tooltip / 详情行
  function badgeOf(t) {
    if (t.level === 'ok') return { cls: 'ok', txt: '已回执' };
    if (t.verdict === '已作废') return { cls: 'ok', txt: '已作废' };
    if (t.verdict === '已回执·外层未结') return { cls: 'warn', txt: '外层未结' };
    if (t.verdict === '已干完·未回执') return { cls: 'err', txt: '未回执' };
    if (t.verdict === '超时未交付') return { cls: 'err', txt: '超时' };
    if (t.verdict === '消息没进会话') return { cls: 'err', txt: '没送到' };
    if (t.verdict === '在跑') return { cls: 'warn', txt: '在跑' };
    if (t.verdict === '回合结束·结论为空') return { cls: 'warn', txt: '空结论' };
    return { cls: 'warn', txt: '判不了' };
  }

  // 2. 一行：徽标 + 目标 + 时长，第二行放判定详情和按钮（只有「未回执」给补投）
  function rowOf(t) {
    const b = badgeOf(t);
    const row = el('div', 'dg-row dg-' + b.cls);
    const top = el('div', 'dg-row-t');
    top.appendChild(el('span', 'dg-badge ' + b.cls, b.txt));
    top.appendChild(el('span', 'dg-to', t.to || '?'));
    top.appendChild(el('span', 'dg-age', t.ageMin >= 0 ? t.ageMin + ' 分' : '—'));
    row.appendChild(top);

    const sub = el('div', 'dg-row-sub');
    sub.appendChild(el('span', 'dg-detail', t.detail || ''));
    const acts = el('div', 'dg-row-acts');
    if (t.verdict === '已干完·未回执') {
      const fix = el('button', 'dg-btn', '补投回执');
      fix.title = '把目标会话那一轮的结论投回派发方（人点才发生）';
      fix.addEventListener('click', async () => {
        fix.disabled = true;
        let r = null;
        try { r = await D.dogFix(t.id); } catch (e) { console.warn('[dispatch] 补投失败', e); r = null; }
        if (window.__tbsToast) window.__tbsToast(r && r.ok ? ('已补投：' + t.id) : ('补投没成：' + ((r && r.err) || '未知')), !(r && r.ok), 8000);
        fix.disabled = false;
        refresh(true);
      });
      acts.appendChild(fix);
    }
    const openBtn = el('button', 'dg-btn dg-btn-ghost', '单子');
    openBtn.title = '用系统程序打开这张派发单的 JSON';
    openBtn.addEventListener('click', () => { if (D && D.dogOpen) D.dogOpen(t.id); });
    acts.appendChild(openBtn);
    sub.appendChild(acts);
    row.appendChild(sub);
    row.title = t.id + ' · 派发方 ' + (t.from || '?');
    return row;
  }

  // 2b. 待批准：confirm 级的派发等人一键放行（清单来自 外壳\data\pet\待批准.json，和工具读同一份）
  async function loadApprovals() {
    if (!D || !D.approvals) return [];
    try { const r = await D.approvals(); return (r && r.ok && r.list) || []; } catch (e) {
      console.warn('[dispatch] 待批准读取失败', e); return [];
    }
  }
  function renderApprovals(items) {
    appr.innerHTML = '';
    if (!items.length) { appr.style.display = 'none'; return; }
    appr.style.display = '';
    appr.appendChild(el('div', 'dg-sec-t', '待批准 ' + items.length + ' 条 —— 点「批准」就当场执行（派发 / 发送）'));
    items.forEach((a) => {
      const outbound = a.to === '__outbound__';
      const row = el('div', 'dg-row dg-warn');
      const top = el('div', 'dg-row-t');
      top.appendChild(el('span', 'dg-badge warn', outbound ? '待发送' : '待批准'));
      top.appendChild(el('span', 'dg-to', a.toTitle || a.to || '?'));
      row.appendChild(top);
      const sub = el('div', 'dg-row-sub');
      sub.appendChild(el('span', 'dg-detail', (a.text || '').slice(0, 120)));
      const acts = el('div', 'dg-row-acts');

      const okBtn = el('button', 'dg-btn', '批准');
      okBtn.title = outbound ? '批准后按通道优先级把这句话发出去' : '当场派出这条任务（等同在聊天里点头）';
      okBtn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        okBtn.disabled = true;
        let r = null;
        try { r = await D.approve(a.id); } catch (e) { console.warn('[dispatch] 批准失败', e); r = null; }
        if (window.__tbsToast) window.__tbsToast(r && r.ok ? (outbound ? '已批准并发出' : '已批准并派出') : ('批准没成：' + ((r && r.err) || '未知')), !(r && r.ok), 8000);
        refresh(true);
      });
      const noBtn = el('button', 'dg-btn dg-btn-ghost', '忽略');
      noBtn.title = outbound ? '不发这条，从待批准队列删掉' : '不派这条，从待批准队列删掉';
      noBtn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        noBtn.disabled = true;
        let r = null;
        try { r = await D.drop(a.id); } catch (e) { console.warn('[dispatch] 忽略失败', e); r = null; }
        if (window.__tbsToast) window.__tbsToast(r && r.ok ? '已忽略这条' : ('忽略没成：' + ((r && r.err) || '未知')), !(r && r.ok), 8000);
        refresh(true);
      });
      acts.appendChild(okBtn);
      acts.appendChild(noBtn);
      sub.appendChild(acts);
      row.appendChild(sub);
      row.title = a.id + (a.reason ? ' · 原因：' + a.reason : '');
      appr.appendChild(row);
    });
  }

  // 2c. 定时触发（Trigger）：到点自动派；confirm 级会落进上面的待批准，仍由人放行
  //     2026-11-30 起这里能增 / 改 / 删 / 立即执行 / 看历史（以前只有「开 / 关」，新建要手改 定时.json）
  let timerDraft = null;      // 正在编辑的表单（null = 列表态）；轮询刷新时不覆盖输入
  let timerHistory = null;    // null = 收起；数组 = 展开的历史
  let dropConfirm = 0;        // 删除的两步确认（6 秒收回）
  let dropTimer = null;
  const say = (msg, bad) => {
    if (window.__tbsToast) window.__tbsToast(msg, !!bad, bad ? 10000 : 5000);
  };
  async function loadTimers() {
    if (!D || !D.timers) return [];
    try { const r = await D.timers(); return (r && r.ok && r.tasks) || []; } catch (e) {
      console.warn('[dispatch] 定时任务读取失败', e); return [];
    }
  }
  function fmtAt(ms) {
    const n = Number(ms) || 0;
    if (!n) return '—';
    const d = new Date(n);
    const p = (x) => (x < 10 ? '0' : '') + x;
    return (d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function startDraft(task) {
    timerDraft = task
      ? { mode: 'edit', id: task.id, time: task.time || '', title: task.title || '', text: task.text || '', enabled: task.enabled !== false, err: '' }
      : { mode: 'new', id: '', time: '', title: '', text: '', enabled: true, err: '' };
    dropConfirm = 0;
    renderTimers(lastTimers);
  }
  let lastTimers = [];
  function draftForm() {
    const st = timerDraft;
    const box = el('div', 'dg-timer-form');
    const timeInp = el('input', 'dg-input');
    timeInp.placeholder = '09:30';
    timeInp.value = st.time || '';
    timeInp.maxLength = 5;
    const titleInp = el('input', 'dg-input');
    titleInp.placeholder = '标题（可空，默认取内容前 24 字）';
    titleInp.value = st.title || '';
    const textInp = el('textarea', 'dg-input dg-textarea');
    textInp.placeholder = '到点要派出去的那句话（例如：提醒我整理今天的待办）';
    textInp.value = st.text || '';
    const line1 = el('div', 'dg-timer-line');
    line1.appendChild(el('span', 'dg-timer-lab', '时间'));
    line1.appendChild(timeInp);
    line1.appendChild(titleInp);
    const enLab = el('label', 'dg-timer-en');
    const en = el('input', '');
    en.type = 'checkbox';
    en.checked = st.enabled !== false;
    enLab.appendChild(en);
    enLab.appendChild(el('span', '', '保存后开启'));
    line1.appendChild(enLab);
    box.appendChild(line1);
    box.appendChild(textInp);
    if (st.err) box.appendChild(el('div', 'dg-timer-err', st.err));
    const acts = el('div', 'dg-timer-line');
    const saveBtn = el('button', 'dg-btn', st.mode === 'edit' ? '保存修改' : '添加');
    const backBtn = el('button', 'dg-btn dg-btn-ghost', '取消');
    saveBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const req = { time: timeInp.value, title: titleInp.value, text: textInp.value, enabled: en.checked };
      if (st.mode === 'edit') req.id = st.id;
      saveBtn.disabled = true;
      Promise.resolve(D.timerSave(req)).then((r) => {
        saveBtn.disabled = false;
        if (!r || !r.ok) { st.err = '没保存：' + ((r && r.err) || '未知原因'); renderTimers(lastTimers); return; }
        timerDraft = null;
        say((r.created ? '已添加定时：' : '已保存：') + ((r.task && r.task.time) || '') + ' ' + ((r.task && r.task.title) || ''));
        refresh(true);
      }).catch((e) => {
        saveBtn.disabled = false;
        st.err = '没保存：' + ((e && e.message) || e);
        renderTimers(lastTimers);
      });
    });
    backBtn.addEventListener('click', (ev) => { ev.stopPropagation(); timerDraft = null; renderTimers(lastTimers); });
    acts.appendChild(saveBtn);
    acts.appendChild(backBtn);
    acts.appendChild(el('span', 'dg-detail', '新建 / 修改都只写 定时.json；到点判定仍由主进程按「今天这格跑没跑」补一次'));
    box.appendChild(acts);
    return box;
  }
  function renderTimers(items) {
    lastTimers = items || [];
    timers.innerHTML = '';
    if (!items.length && !timerDraft) { timers.style.display = 'none'; return; }
    timers.style.display = '';
    const hd = el('div', 'dg-sec-row');
    hd.appendChild(el('div', 'dg-sec-t', '定时触发 ' + items.length + ' 条（到点自动派，开关 / 改 / 删都在这里）'));
    const addBtn = el('button', 'dg-btn', '＋ 新增');
    addBtn.title = '新增一条定时任务：时间 + 一句话，保存就写进 定时.json';
    addBtn.addEventListener('click', (ev) => { ev.stopPropagation(); startDraft(null); });
    const hisBtn = el('button', 'dg-btn' + (timerHistory ? '' : ' dg-btn-ghost'), timerHistory ? '收起历史' : '历史');
    hisBtn.title = '看每条最近跑成没跑成（定时-已跑.json 的记录，按 45 天裁）';
    hisBtn.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      if (timerHistory) { timerHistory = null; renderTimers(lastTimers); return; }
      let r = null;
      try { r = await D.timerHistory(60); } catch (e) { r = null; }
      if (!r || !r.ok) { say('历史读不到：' + ((r && r.err) || '未知'), true); return; }
      timerHistory = r.rows || [];
      renderTimers(lastTimers);
    });
    hd.appendChild(addBtn);
    hd.appendChild(hisBtn);
    timers.appendChild(hd);

    if (timerDraft) timers.appendChild(draftForm());

    items.forEach((t) => {
      const row = el('div', 'dg-timer');
      const main = el('div', 'dg-timer-main');
      main.appendChild(el('span', 'dg-timer-t', (t.time || '—') + '  ' + (t.title || t.id)));
      main.appendChild(el('span', 'dg-detail', String(t.text || '').slice(0, 90)));
      row.appendChild(main);

      const last = t.last;
      const lb = el('span', 'dg-timer-last' + (last && last.ok === false ? ' bad' : (last && (last.ok === true || last.pending) ? ' ok' : '')),
        last ? ((last.pending ? '进行中' : (last.ok ? '上次成功' : '上次失败')) + ' · ' + fmtAt(last.at)) : '还没跑过');
      if (last && last.error) lb.title = String(last.error);
      row.appendChild(lb);

      const tg = el('button', 'dg-btn' + (t.enabled ? '' : ' dg-btn-ghost'), t.enabled ? '已开启' : '已关闭');
      tg.title = '切换这条定时任务（只改 定时.json，不到点什么都不做）';
      tg.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        tg.disabled = true;
        let r = null;
        try { r = await D.timerToggle(t.id, !t.enabled); } catch (e) { console.warn('[dispatch] 定时开关失败', e); r = null; }
        say(r && r.ok ? ((t.enabled ? '已关闭' : '已开启') + '：' + (t.title || t.id)) : ('切换没成：' + ((r && r.err) || '未知')), !(r && r.ok));
        refresh(true);
      });
      row.appendChild(tg);

      const run = el('button', 'dg-btn', '立即执行');
      run.title = '现在派一次（不算今天的定时，到点仍会照常跑；confirm 级的活会先进待批准）';
      run.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        run.disabled = true;
        let r = null;
        try { r = await D.timerRun(t.id); } catch (e) { r = null; }
        run.disabled = false;
        say(r && r.ok ? ('已派出去：' + (t.title || t.id) + '（pid ' + r.pid + '）') : ('没派成：' + ((r && r.err) || '未知')), !(r && r.ok));
        refresh(true);
      });
      row.appendChild(run);

      const ed = el('button', 'dg-btn dg-btn-ghost', '编辑');
      ed.addEventListener('click', (ev) => { ev.stopPropagation(); startDraft(t); });
      row.appendChild(ed);

      const del = el('button', 'dg-btn dg-btn-ghost dg-btn-bad', '删除');
      del.title = '删掉这条定时任务（只删 定时.json 里这一条，历史记录按 45 天自己裁）';
      del.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        if (dropConfirm !== t.id) {
          dropConfirm = t.id;
          del.textContent = '再点一次确认';
          del.classList.add('ask');
          say('再点一次就删掉：' + (t.title || t.id) + '（6 秒内有效）', false);
          if (dropTimer) clearTimeout(dropTimer);
          dropTimer = setTimeout(() => {
            dropConfirm = 0; dropTimer = null;
            if (del.parentNode) { del.textContent = '删除'; del.classList.remove('ask'); }
          }, 6000);
          return;
        }
        dropConfirm = 0;
        if (dropTimer) { clearTimeout(dropTimer); dropTimer = null; }
        del.disabled = true;
        let r = null;
        try { r = await D.timerRemove(t.id); } catch (e) { r = null; }
        del.disabled = false;
        say(r && r.ok ? ('已删除：' + (t.title || t.id)) : ('没删成：' + ((r && r.err) || '未知')), !(r && r.ok));
        refresh(true);
      });
      row.appendChild(del);
      timers.appendChild(row);
    });

    if (timerHistory) {
      const hs = el('div', 'dg-timer-his');
      hs.appendChild(el('div', 'dg-sec-t', '历史（最近 ' + timerHistory.length + ' 条）' + (timerHistory.length ? '' : ' —— 还没跑过')));
      timerHistory.slice(0, 60).forEach((h) => {
        const line = el('div', 'dg-timer-his-row');
        line.appendChild(el('span', 'dg-timer-his-t', fmtAt(h.at) + '  ' + h.id));
        line.appendChild(el('span', 'dg-timer-last' + (h.pending ? '' : (h.ok ? ' ok' : ' bad')), h.pending ? '进行中' : (h.ok ? '成功' : '失败')));
        if (h.error) line.appendChild(el('span', 'dg-detail', h.error));
        hs.appendChild(line);
      });
      timers.appendChild(hs);
    }
  }

  // 3b. 工单页签（2026-12-03 · P0 影子层）：只读列表，不提供开单 / 持有 / 交接按钮
  const tkNote = el('div', 'dg-detail', 'P0 影子层：只记录，不投递');
  const tkCounts = el('div', 'dg-counts');
  const tkList = el('div', 'dg-list');
  paneT.appendChild(tkNote);
  paneT.appendChild(tkCounts);
  paneT.appendChild(tkList);

  const TK_STATE = { observed: '观察', queued: '排队', running: '在跑', waiting: '待人', done: '已结', failed: '失败', cancelled: '作废', timeout: '超时' };
  const TK_END = { done: 1, failed: 1, cancelled: 1, timeout: 1 };

  function tkBadge(t) {
    if (t.state === 'done') return { cls: 'ok', txt: '已结' };
    if (t.state === 'failed' || t.state === 'timeout') return { cls: 'err', txt: TK_STATE[t.state] };
    if (t.state === 'running' && t.stale) return { cls: 'err', txt: '掉线' };
    if (t.state === 'running') return { cls: 'warn', txt: '在跑' };
    if (t.state === 'waiting') return { cls: 'warn', txt: '待人' };
    if (t.state === 'queued') return { cls: 'warn', txt: '排队' };
    return { cls: 'mute', txt: '观察' };
  }

  function tkRowOf(t) {
    const b = tkBadge(t);
    const row = el('div', 'dg-row' + (b.cls && b.cls !== 'mute' ? ' dg-' + b.cls : ''));
    const top = el('div', 'dg-row-t');
    top.appendChild(el('span', 'dg-badge ' + b.cls, b.txt));
    top.appendChild(el('span', 'dg-to', t.title || t.id));
    top.appendChild(el('span', 'dg-age', t.state === 'running' && t.ageMin >= 0 ? t.ageMin + ' 分' : (t.project || '—')));
    row.appendChild(top);

    const h = t.holder || {};
    const holder = h.sessionId ? ((h.kind || '?') + '·' + (h.title || String(h.sessionId).slice(-8))) : '没人拿';
    const sub = el('div', 'dg-row-sub');
    sub.appendChild(el('span', 'dg-detail', ((t.source && t.source.id) || '—') + ' → ' + holder + ' · ' + t.id + (t.stale ? ' · 心跳断了' : '')));
    const acts = el('div', 'dg-row-acts');
    const openBtn = el('button', 'dg-btn dg-btn-ghost', '单子');
    openBtn.title = '用系统程序打开这张工单的 JSON';
    openBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (D && D.ticketOpen) D.ticketOpen(t.id);
    });
    acts.appendChild(openBtn);
    sub.appendChild(acts);
    row.appendChild(sub);
    row.title = (t.mandate || '') + (t.handoff && t.handoff.next ? '\n下一步：' + t.handoff.next : '');
    return row;
  }

  async function refreshTickets(manual) {
    if (!D || !D.tickets) {
      tkList.innerHTML = '';
      tkList.appendChild(el('div', 'dg-empty', '工单接口没接上：重启一次工作台'));
      return;
    }
    let r = null;
    try { r = await D.tickets(); } catch (e) { console.warn('[dispatch] 工单读取失败', e); r = null; }
    if (disposed) return;
    if (!r || !r.ok) {
      tkCounts.innerHTML = '';
      tkList.innerHTML = '';
      tkList.appendChild(el('div', 'dg-empty', '读不到工单：' + ((r && r.err) || '未知原因')));
      return;
    }
    const rows = r.tickets || [];
    const open = rows.filter((t) => !TK_END[t.state]);
    const closed = rows.filter((t) => TK_END[t.state]);
    const c = (r.summary && r.summary.counts) || {};
    const pol = r.policy || {};
    tkCounts.innerHTML = '';
    tkCounts.appendChild(el('span', 'dg-k', '观察 ' + (c.observed || 0)));
    tkCounts.appendChild(el('span', 'dg-k', '排队 ' + (c.queued || 0)));
    tkCounts.appendChild(el('span', 'dg-k' + (c.running ? ' dg-k-bad' : ''), '在跑 ' + (c.running || 0)));
    tkCounts.appendChild(el('span', 'dg-k', '待人 ' + (c.waiting || 0)));
    tkCounts.appendChild(el('span', 'dg-k', '已结 ' + ((c.done || 0) + (c.failed || 0) + (c.cancelled || 0) + (c.timeout || 0))));
    tkNote.textContent = 'P0 影子层：只记录，不投递 · 总闸 ' + (pol.mode || 'observe')
      + ' · 并发 ' + (pol.concurrency || 3) + ' · 源 ' + Object.keys(pol.sources || {}).length
      + ' 个（点「单子」看原始 JSON）';

    tkList.innerHTML = '';
    if (!rows.length) {
      tkList.appendChild(el('div', 'dg-empty', '还没有工单。外部事件进来时会按策略记一张；想先看效果，让 AI「试一条影子事件」。'));
      return;
    }
    if (open.length) {
      tkList.appendChild(el('div', 'dg-sec-t', '未结 ' + open.length + ' 张'));
      open.forEach((t) => tkList.appendChild(tkRowOf(t)));
    }
    if (closed.length) {
      tkList.appendChild(el('div', 'dg-sec-t', '已结 ' + closed.length + ' 张（只列最近 20）'));
      closed.slice(0, 20).forEach((t) => tkList.appendChild(tkRowOf(t)));
    }
  }

  function setTab(next) {
    tab = next;
    tabD.classList.toggle('is-on', next === 'dispatch');
    tabT.classList.toggle('is-on', next === 'tickets');
    paneD.style.display = next === 'dispatch' ? '' : 'none';
    paneT.style.display = next === 'tickets' ? '' : 'none';
    if (next === 'tickets') refreshTickets(true);
  }
  tabD.addEventListener('click', (ev) => { ev.stopPropagation(); setTab('dispatch'); });
  tabT.addEventListener('click', (ev) => { ev.stopPropagation(); setTab('tickets'); });

  // 3. 刷新：默认只看未闭环；已闭环只报个数，不占地方
  async function refresh(manual) {
    if (disposed || !D || !D.dog) { note.textContent = '巡检不可用'; return; }
    let r = null, ap = [], tm = [];
    try {
      const out = await Promise.all([D.dog(), loadApprovals(), loadTimers()]);
      r = out[0]; ap = out[1]; tm = out[2];
    } catch (e) { console.warn('[dispatch] 巡检调用失败', e); r = null; }
    if (disposed) return;
    renderApprovals(ap);
    if (timerDraft) lastTimers = tm; else renderTimers(tm);   // 正在填表单时别被 60 秒轮询冲掉输入
    if (!r || !r.ok) {
      note.textContent = '巡检失败';
      list.innerHTML = '';
      list.appendChild(el('div', 'dg-empty', '读不到派发单：' + ((r && r.err) || '未知原因')));
      return;
    }
    const d = r.data || {};
    note.textContent = (manual ? '刚巡检 · ' : '') + '60 秒自动';
    const tickets = d.tickets || [];
    const open = tickets.filter((x) => x.level !== 'ok');

    counts.innerHTML = '';
    counts.appendChild(el('span', 'dg-k', '待回执 ' + (d.counts && d.counts.pending || 0)));
    counts.appendChild(el('span', 'dg-k' + (d.counts && d.counts.timeout ? ' dg-k-bad' : ''), '超时 ' + (d.counts && d.counts.timeout || 0)));
    counts.appendChild(el('span', 'dg-k', '已闭环 ' + (d.counts && d.counts.done || 0)));
    if (open.length) counts.appendChild(el('span', 'dg-k dg-k-bad', '要看 ' + open.length));

    list.innerHTML = '';
    if (!open.length) {
      const th = d.thresholds ? (d.thresholds.warnMin + '/' + d.thresholds.errMin + ' 分') : '30/60 分';
      list.appendChild(el('div', 'dg-empty', '没有待处理的派发单（阈值 ' + th + '）'));
    } else {
      open.slice()
        .sort((a, b) => (a.level === b.level ? 0 : (a.level === 'err' ? -1 : 1)))
        .forEach((t) => list.appendChild(rowOf(t)));
    }

    foot.innerHTML = '';
    foot.appendChild(el('span', 'dg-foot-t', '上次巡检 ' + (d.checkedAt || '—')));
    if (tab === 'tickets') refreshTickets(false);
  }

  refresh(false);
  timer = setInterval(() => { if (!disposed) refresh(false); }, 60000);
  return () => { disposed = true; if (timer) clearInterval(timer); };
};

/* ══════════════════════════════════════════════════════════════════
   派发巡检弹窗（2026-11-25：从常驻面板 `pet-dog` 收进设置工具条）
   复用 renderers['dispatch-board']：同一套渲染 + 60 秒轮询；关掉弹窗即 dispose，不留后台定时器。
   入口（2026-12-01）：程序开发 工具条「派发」+ 人格场景工具条「派发台账」。
   新建派活只在程序开发（跨项目并行）；人格场景这枚只用来查看台账与管定时任务
   （弹窗里的定时段是定时任务唯一的可管理入口，别因为「人格不派活」就一起摘掉）。
   ══════════════════════════════════════════════════════════════════ */
window.openDispatchBoard = function () {
  var old = document.getElementById('dg-modal');
  if (old && old.parentNode) old.parentNode.removeChild(old);
  function mk(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }

  // 1. 骨架：遮罩 + 头（标题 / 关闭）+ 操作条 + 体 + 脚；体与操作条全交给 dispatch-board 渲染
  var mask = mk('div', 'psed-mask'); mask.id = 'dg-modal';
  var dlg = mk('div', 'psed-dlg cfg-dlg dg-modal');
  var head = mk('div', 'cfg-head');
  var hw = mk('div', 'cfg-hw');
  hw.appendChild(mk('div', 'cfg-title', '派发台账 / 工单'));
  hw.appendChild(mk('div', 'cfg-sub', '派发：待批准 / 定时触发 / 超时未回执 / 补投回执；工单：谁在拿、做到哪（P0 只记录，不投递）。每 60 秒自动扫。'));
  var x = mk('button', 'cfg-x', '✕'); x.title = '关闭（Esc）'; x.type = 'button';
  head.appendChild(hw); head.appendChild(x);
  var bar = mk('div', 'dg-modal-bar');
  var body = mk('div', 'dg-modal-body');
  var foot = mk('div', 'cfg-foot');
  foot.appendChild(mk('div', 'cfg-fh', '关掉弹窗就不再有后台轮询；要再看时点「设置 → 派发」。'));
  var bClose = mk('button', 'cfg-btn is-primary', '关闭'); bClose.type = 'button';
  foot.appendChild(bClose);
  dlg.appendChild(head); dlg.appendChild(bar); dlg.appendChild(body); dlg.appendChild(foot);
  mask.appendChild(dlg);

  // 2. 渲染：收下渲染器返回的 cleanup，关闭时清掉 60 秒轮询
  var dispose = null;
  try {
    var render = renderers['dispatch-board'];
    if (typeof render === 'function') dispose = render(body, {}, bar) || null;
    else body.appendChild(mk('div', 'dg-empty', '派发面板渲染器没注册：重启一次工作台。'));
  } catch (e) { wbWarn(e) }

  function close() {
    try { if (typeof dispose === 'function') dispose(); } catch (e) { wbWarn(e) }
    document.removeEventListener('keydown', onKey);
    if (mask.parentNode) mask.parentNode.removeChild(mask);
  }
  function onKey(ev) { if (ev.key === 'Escape' || ev.keyCode === 27) { ev.stopPropagation(); close(); } }
  x.addEventListener('click', close);
  bClose.addEventListener('click', close);
  mask.addEventListener('mousedown', function (ev) { if (ev.target === mask) close(); });
  document.addEventListener('keydown', onKey);

  // 3. 挂到 body 才可见
  document.body.appendChild(mask);
  return true;
};

/* ══════════════════════════════════════════════════════════════════
   派给项目（弹窗；2026-11-25 建，2026-12-01 收窄）
   为什么有它：壳外脚本拿不到引擎 token（token 只在壳内存、server.log 已脱敏），
   所以派活只能由主进程起 工具\dispatch.mjs（子进程继承 process.env.DSH_TOKEN）。
   派给谁（2026-12-01 改）：只有「程序开发」挂多条会话（多项目并行，引擎原生侧栏 + 目录即归属），
   其余 7 个场景共用一条主会话 —— 跨场景派发没有对象，认出来也是「派给自己」。
   所以候选 = 本场景的目录会话，按项目目录分组；自己这条不出现（后端也会挡）。
   回执回到「派发方」= 用户此刻在看的这条会话（__panelSession，来自 __pinDiag.stored）。
   ══════════════════════════════════════════════════════════════════ */
window.openDispatchNew = function (preset) {
  function mk(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function toast(msg, bad, ms) { try { if (window.__tbsToast) window.__tbsToast(msg, !!bad, ms || (bad ? 8000 : 4000)); } catch (e) { wbWarn(e) } }

  var api = window.app && window.app.dispatch;
  if (!api || typeof api.send !== 'function') {
    toast('派发通道没接上：主进程 / preload 还是旧的，重启一次工作台', true, 8000);
    return Promise.resolve(null);
  }

  // 0. 身份：本场景 / 本面板 / 我这条会话（派发方）。
  //    ME 取自 __panelSession（refreshDiag 每轮写 __pinDiag.stored），不是场景 json 的静态 sessionId。
  var SCENE = (preset && preset.scene) || 'code-dev';
  var PANEL = (preset && preset.panel) || 'cd-ai';
  var ME = String((window.__panelSession && window.__panelSession[PANEL]) || '');
  var sessApi = window.app && window.app.sceneSessions;

  // 1. 骨架（与设置 / 能力弹窗同一套 cfg-*）
  var old = document.getElementById('dgn-modal');
  if (old && old.parentNode) old.parentNode.removeChild(old);
  var mask = mk('div', 'psed-mask'); mask.id = 'dgn-modal';
  var dlg = mk('div', 'psed-dlg cfg-dlg');
  var head = mk('div', 'cfg-head');
  var hw = mk('div', 'cfg-hw');
  var hT = mk('div', 'cfg-title', '派给项目');
  var hS = mk('div', 'cfg-sub', '把活交给另一个项目目录的会话，你继续当前项目；干完回执回到这条会话。');
  hw.appendChild(hT); hw.appendChild(hS);
  var x = mk('button', 'cfg-x', '✕'); x.type = 'button'; x.title = '关闭（Esc）';
  head.appendChild(hw); head.appendChild(x);
  var body = mk('div', 'cfg-body');
  var foot = mk('div', 'cfg-foot');
  var fh = mk('div', 'cfg-fh', '');
  foot.appendChild(fh);
  var bCancel = mk('button', 'cfg-btn', '取消'); bCancel.type = 'button';
  var bSend = mk('button', 'cfg-btn is-primary', '派发'); bSend.type = 'button';
  foot.appendChild(bCancel); foot.appendChild(bSend);
  dlg.appendChild(head); dlg.appendChild(body); dlg.appendChild(foot);
  mask.appendChild(dlg);

  // 2. 表单：派给哪个项目 + 要派的事
  var sec = mk('div', 'sc-sec');
  var grid = mk('div', 'sc-grid');
  var fTarget = mk('div', 'sc-field is-wide');
  fTarget.appendChild(mk('label', 'sc-fl', '派给哪个项目'));
  var sel = mk('select', 'sc-in');
  sel.disabled = true;
  var optLoading = mk('option', '', '正在读本场景的会话…'); optLoading.value = '__loading';
  sel.appendChild(optLoading);
  fTarget.appendChild(sel);
  var fhT = mk('div', 'sc-fh', '只列本场景（程序开发）的会话，按项目目录分组；你自己这条不在里面。');
  fTarget.appendChild(fhT);
  var fText = mk('div', 'sc-field is-wide');
  fText.appendChild(mk('label', 'sc-fl', '要派的事'));
  var ta = mk('textarea', 'sc-in is-area');
  ta.rows = 5;
  ta.placeholder = '例如：把 mlw 的 Git 面板里那三个未提交文件分成两次提交，别动源码';
  fText.appendChild(ta);
  fText.appendChild(mk('div', 'sc-fh', '写清要它做成什么样；回执会按这条对账（别只写「看着办」）。'));
  grid.appendChild(fTarget); grid.appendChild(fText);
  sec.appendChild(grid);
  body.appendChild(sec);
  var warn = mk('div', 'sc-warn'); warn.style.display = 'none';
  body.appendChild(warn);

  // 3. 候选 = 本场景的目录会话，按目录分组（2026-12-01 收窄）
  //    只列本场景：8 个场景共用一条主会话，跨场景派发没有对象；唯一挂多会话的是程序开发。
  //    排除三类：自己（派给自己没意义，后端也会挡）、归档（丢废纸篓）、_临时 下的通道会话（不是项目）。
  var syncSend = function () {
    var to = String(sel.value || '');
    var ok = !!to && to !== '__loading' && to !== '__none' && to !== ME;
    if (ok) ok = !!String(ta.value || '').trim();
    bSend.disabled = !ok;
  };
  if (typeof sessApi === 'function') {
    Promise.resolve(sessApi(SCENE, PANEL)).then(function (r) {
      var rows = (r && r.ok && r.sessions) || [];
      var byDir = {}, order = [];
      rows.forEach(function (s) {
        if (!s || !s.id || s.archived) return;
        if (String(s.id) === ME) return;
        if (/_临时[\\/]/.test(String(s.cwd || ''))) return;
        var d = String(s.dir || '').trim() || String(s.cwd || '').split(/[\\/]/).filter(Boolean).pop() || '未归类';
        if (!byDir[d]) { byDir[d] = []; order.push(d); }
        byDir[d].push(s);
      });
      sel.innerHTML = '';
      if (!order.length) {
        var o0 = mk('option', '', '没有别的项目会话'); o0.value = '__none';
        sel.appendChild(o0);
        sel.disabled = true;
        fhT.textContent = '本场景只挂了一条会话。要在别的项目里并行：先在引擎左侧列表按目录新建一条，再回来派。';
        syncSend();
        return;
      }
      order.forEach(function (d) {
        var g = document.createElement('optgroup');
        g.label = d;
        byDir[d].forEach(function (s) {
          var o = mk('option', '', String(s.title || s.id));
          o.value = s.id;
          o.title = String(s.cwd || '') + '\n' + s.id;
          g.appendChild(o);
        });
        sel.appendChild(g);
      });
      sel.disabled = false;
      syncSend();
    }).catch(function (e) {
      wbWarn(e);
      sel.innerHTML = '';
      var oe = mk('option', '', '读不到本场景的会话列表'); oe.value = '__none';
      sel.appendChild(oe);
      sel.disabled = true;
      syncSend();
    });
  } else {
    sel.innerHTML = '';
    var on = mk('option', '', '壳还没接会话列表通道，重启一次工作台'); on.value = '__none';
    sel.appendChild(on);
    syncSend();
  }
  ta.addEventListener('input', syncSend);
  sel.addEventListener('change', syncSend);

  function close() {
    try { if (mask.parentNode) mask.parentNode.removeChild(mask); } catch (e) { wbWarn(e) }
    document.removeEventListener('keydown', onKey);
  }
  function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }
  x.addEventListener('click', close);
  bCancel.addEventListener('click', close);
  mask.addEventListener('mousedown', function (e) { if (e.target === mask) close(); });
  document.addEventListener('keydown', onKey);

  // 4. 派发：主进程起 dispatch.mjs（--no-watch，回执走消息投回来）；失败把最后几行原样摆出来
  //    from 显式传 ME：主进程只在没传时才回退场景主会话，而 code-dev 切过会话后那不是现状。
  function send() {
    var text = String(ta.value || '').trim();
    var to = String(sel.value || '');
    if (!to || to === '__loading' || to === '__none') { fh.textContent = '先选一个项目会话'; fh.className = 'cfg-fh is-bad'; return; }
    if (ME && to === ME) { fh.textContent = '目标就是你自己这条会话，换一个项目'; fh.className = 'cfg-fh is-bad'; return; }
    if (!text) { fh.textContent = '先写「要派的事」'; fh.className = 'cfg-fh is-bad'; return; }
    bSend.disabled = true;
    var old = bSend.textContent; bSend.textContent = '派发中…';
    fh.textContent = ''; fh.className = 'cfg-fh';
    warn.style.display = 'none'; warn.textContent = '';
    api.send({ to: to, text: text, scene: SCENE, from: ME }).then(function (r) {
      bSend.disabled = false; bSend.textContent = old;
      if (r && r.ok) {
        toast('已派出' + (r.ticket ? '（单号 ' + r.ticket + '）' : '') + '；干完回执会回到这条会话。', false, 5000);
        close();
        return;
      }
      var tail = String((r && (r.err || r.out)) || '没回话').trim().split('\n').filter(Boolean).slice(-3).join('\n');
      fh.textContent = '没派出去'; fh.className = 'cfg-fh is-bad';
      warn.textContent = tail || '没回话';
      warn.style.display = '';
    }).catch(function (e) {
      bSend.disabled = false; bSend.textContent = old;
      fh.textContent = '没派出去'; fh.className = 'cfg-fh is-bad';
      warn.textContent = String((e && e.message) || e);
      warn.style.display = '';
    });
  }
  bSend.addEventListener('click', send);

  document.body.appendChild(mask);
  setTimeout(function () { try { ta.focus(); } catch (e) { wbWarn(e) } }, 60);
  return Promise.resolve(null);
};

/* ══════════════════════════════════════════════════════════════════
   OA 运维场景 · 文件面板（type = "file"）
   meta.mode = 'local' → 只显本地；'cloud' → 只显云端；缺省 → 左右双栏
   每个面板自带【工具条 + 列表】，互不串线
   ══════════════════════════════════════════════════════════════════ */
