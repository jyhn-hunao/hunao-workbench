// 渲染分区 · dev-conv（2026-12-07 · 超线拆分）
//
// 本组面板：conversations
// 从 renderers-dev.js 整段切出，块内实现一行未改；加载顺序见 index.html。
//
/* global convPrettyTitle, convTimeLabel, el, newMainConversation, panelPartition, renderers, soloHarnessPartition, wbWarn */
renderers.conversations = (body, meta, head) => {
  body.classList.add('convs-panel');
  const api = window.app || {};
  const scene = String((meta && meta.scenario) || 'pet');
  const panelId = String((meta && meta.targetPanel) || 'pet-ai');
  const toast = function (msg, bad, ms) {
    try {
      if (typeof window.__tbsToast === 'function') { window.__tbsToast(msg, !!bad, ms || (bad ? 12000 : 5000)); return; }
    } catch (e) { wbWarn(e) }
    try { console.warn('[convs] ' + msg); } catch (e2) { /* 可静默：console.warn 自身失败，已无处可写 */ }
  };

  let rows = [];
  let busy = false;
  let archivedOpen = false;
  let timer = null;

  // 对话体积只用来写确认文案（KB / MB），不需要精确
  const sizeText = function (n) {
    const b = Number(n) || 0;
    if (b < 1024) return b + ' B';
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
    return (b / 1024 / 1024).toFixed(1) + ' MB';
  };

  const wrap = el('div', 'convs-wrap');
  const list = el('div', 'convs-list');
  const status = el('div', 'convs-status', '');
  wrap.appendChild(list);
  wrap.appendChild(status);
  body.appendChild(wrap);

  const addBtn = el('button', 'file-refresh', '＋ 新建');
  addBtn.type = 'button';
  addBtn.title = '新建一条对话；旧对话保留在列表里，不会自动归档。';
  if (typeof api.newMainSession !== 'function') {
    addBtn.disabled = true;
    addBtn.textContent = '＋ 新建（需重启）';
    addBtn.title = '主进程/preload 还是旧的：重启工作台后才有「新建对话」';
  }
  if (head) {
    head.classList.add('file-head');
    const acts = el('div', 'file-head-acts ai-head-acts');
    // 导出目录常驻入口：导出完的文件在哪、留档的备份在哪，一眼能打开，不用记路径
    const dirBtn = el('button', 'file-refresh', '📂 导出目录');
    dirBtn.type = 'button';
    dirBtn.title = '打开会话导出目录（导出的 md / zip 与删除前的备份都落在这里）';
    dirBtn.addEventListener('click', function () {
      if (typeof api.openSessionExportDir !== 'function') { toast('主进程还是旧的：重启工作台后再打开', true); return; }
      Promise.resolve(api.openSessionExportDir('')).then(function (r) {
        if (!r || !r.ok) toast('打不开导出目录：' + ((r && r.err) || '未知原因'), true);
      }).catch(function (err) { toast('打不开导出目录：' + String((err && err.message) || err), true); });
    });
    acts.appendChild(dirBtn);
    acts.appendChild(addBtn);
    head.appendChild(acts);
  }

  const rowHtml = function (s) {
    const name = convPrettyTitle(s.title);
    const row = el('div', 'conv-row' + (s.primary ? ' cur' : '') + (s.archived ? ' archived' : ''));
    row.setAttribute('role', 'button');
    row.tabIndex = s.archived ? -1 : 0;
    row.title = name + '\n' + String(s.id || '') + (s.archived ? '\n已归档：只读，恢复入口在工作台设置页' : (s.primary ? '\n当前显示这条对话' : '\n点一下切到这条对话'));
    const main = el('div', 'conv-main');
    main.appendChild(el('span', 'conv-name', name));
    const badges = el('span', 'conv-badges');
    if (s.primary) badges.appendChild(el('span', 'conv-badge cur', '当前'));
    if (s.archived) badges.appendChild(el('span', 'conv-badge arch', '已归档'));
    if (s.temp) badges.appendChild(el('span', 'conv-badge', '临时'));
    main.appendChild(badges);
    row.appendChild(main);
    const foot = el('div', 'conv-foot');
    foot.appendChild(el('span', 'conv-time', convTimeLabel(s.at) || '创建时间未知'));
    if (!s.primary && !s.archived) {
      const act = el('button', 'conv-act', '归档');
      act.type = 'button';
      act.title = '归档这条对话：从列表消失，工作台设置页可恢复';
      act.addEventListener('click', function (ev) {
        ev.stopPropagation();
        archiveRow(s);
      });
      foot.appendChild(act);
    }
    // 导出 / 永久删除（2026-11-30，CRUD 清单 P2）：归档只改名 + 藏起来，正文一个字节不动；
    // 想带走或彻底处理掉一条对话，入口在这里，不用去翻引擎数据目录。
    const exp = el('button', 'conv-act', '导出');
    exp.type = 'button';
    exp.title = '把这条对话导出成 Markdown（要带附件 / 原始日志选 zip）';
    exp.addEventListener('click', function (ev) {
      ev.stopPropagation();
      exportRow(s);
    });
    foot.appendChild(exp);
    if (!s.primary) {
      const del = el('button', 'conv-act is-danger', '删除');
      del.type = 'button';
      del.title = '永久删除这条对话：会先自动导出 Markdown 当备份，再删正文与索引（不可恢复）';
      del.addEventListener('click', function (ev) {
        ev.stopPropagation();
        removeRow(s);
      });
      foot.appendChild(del);
    }
    row.appendChild(foot);
    row.addEventListener('click', function (ev) {
      if (ev && ev.target && ev.target.closest && ev.target.closest('.conv-act')) return;
      if (s.archived) { toast('「' + name + '」已归档，不能切过去；恢复入口在工作台设置页', false, 5000); return; }
      if (s.primary) { toast('正在显示这条对话', false, 3000); return; }
      switchRow(s);
    });
    row.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      ev.preventDefault();
      if (!s.archived && !s.primary) switchRow(s);
    });
    return row;
  };

  const render = function () {
    list.innerHTML = '';
    const active = rows.filter(function (s) { return !s.archived; });
    const archived = rows.filter(function (s) { return s.archived; });
    active.sort(function (a, b) { return (Number(b.primary) - Number(a.primary)) || (Number(b.at || 0) - Number(a.at || 0)); });
    archived.sort(function (a, b) { return Number(b.at || 0) - Number(a.at || 0); });
    if (!active.length && !archived.length) {
      list.appendChild(el('div', 'convs-empty', '还没有对话。点右上角「＋ 新建」开一条。'));
      return;
    }
    active.forEach(function (s) { list.appendChild(rowHtml(s)); });
    if (archived.length) {
      const toggle = el('button', 'convs-arch-toggle', (archivedOpen ? '▾ ' : '▸ ') + '已归档 · ' + archived.length);
      toggle.type = 'button';
      toggle.title = '已归档的对话只读；要恢复去工作台设置页';
      toggle.addEventListener('click', function () {
        archivedOpen = !archivedOpen;
        render();
      });
      list.appendChild(toggle);
      if (archivedOpen) archived.forEach(function (s) { list.appendChild(rowHtml(s)); });
    }
  };

  const fill = function () {
    if (typeof api.sceneSessions !== 'function') {
      status.textContent = '主进程/preload 还是旧的：重启工作台后才有对话列表';
      status.classList.add('bad');
      return;
    }
    status.textContent = '读取中…';
    status.classList.remove('bad');
    Promise.resolve(api.sceneSessions(scene, panelId)).then(function (r) {
      if (!r || !r.ok) {
        status.textContent = '读取失败：' + ((r && r.err) || '未知原因');
        status.classList.add('bad');
        return;
      }
      rows = Array.isArray(r.sessions) ? r.sessions : [];
      status.textContent = rows.length ? (rows.length + ' 条对话') : '';
      render();
      // 存储统计（条数 / 正文体积 / 已归档数）：让人看得见「删了能腾多少」，不是只在删除时才说
      if (typeof api.sessionStorageStats === 'function') {
        Promise.resolve(api.sessionStorageStats()).then(function (st) {
          if (!st || !st.ok || !st.stats) return;
          const s2 = st.stats;
          status.textContent = rows.length + ' 条对话 · 正文 ' + sizeText(s2.bytes) + ' · 已归档 ' + s2.archived + ' 条';
        }).catch(function (e) { wbWarn(e); });
      }
    }).catch(function (err) {
      status.textContent = '读取失败：' + String((err && err.message) || err);
      status.classList.add('bad');
    });
  };

  const switchRow = function (s) {
    if (busy) return;
    if (typeof api.switchMainSession !== 'function') { toast('主进程还是旧的：重启工作台后再切', true); return; }
    busy = true;
    status.textContent = '正在切换…';
    status.classList.remove('bad');
    Promise.resolve(api.switchMainSession(s.id)).then(function (r) {
      if (!r || !r.ok) {
        toast('切到「' + convPrettyTitle(s.title) + '」失败：' + ((r && r.err) || '未知原因'), true);
        busy = false;
        status.textContent = '';
        fill();
        return;
      }
      toast('已切到「' + convPrettyTitle(s.title) + '」' + ((r.warnings && r.warnings.length) ? ' · ' + r.warnings.join('；') : ''), false, 5000);
      busy = false;
      status.textContent = '';
      // 正常路径会收到 harness:rotated{global:true} → 渲染层只重挂 AI 对话面板；这里再兜一次列表刷新（重挂没来时也不至于停在旧表）
      setTimeout(function () { fill(); }, 600);
    }).catch(function (err) {
      toast('切换失败：' + String((err && err.message) || err), true);
      busy = false;
      status.textContent = '';
    });
  };

  const archiveRow = function (s) {
    if (busy) return;
    if (typeof api.archiveMainSession !== 'function') { toast('主进程还是旧的：重启工作台后再归档', true); return; }
    const name = convPrettyTitle(s.title);
    const oldText = '归档「' + name + '」？\n\n它只会从对话列表消失，数据不删除；要恢复去工作台设置页「取消归档」。当前对话不能归档。';
    const run = function () {
      busy = true;
      status.textContent = '正在归档…';
      Promise.resolve(api.archiveMainSession(s.id)).then(function (r) {
        busy = false;
        if (!r || !r.ok) {
          toast('归档失败：' + ((r && r.err) || '未知原因'), true);
          status.textContent = '';
          return;
        }
        toast('已归档「' + name + '」', false, 5000);
        status.textContent = '';
        fill();
      }).catch(function (err) {
        busy = false;
        toast('归档失败：' + String((err && err.message) || err), true);
        status.textContent = '';
      });
    };
    if (typeof window.__wbConfirm !== 'function') {
      let go = false;
      try { go = window.confirm(oldText); } catch (e) { wbWarn(e); }
      if (go) run();
      return;
    }
    busy = true;
    window.__wbConfirm({
      kind: 'warn',
      icon: 'archive',
      title: '归档「' + name + '」？',
      message: '这条对话会从列表里收起来，不算删除。',
      points: [
        '列表里不再显示，展开「已归档」可以查看',
        '正文、附件、导出记录原样保留',
        '随时可在工作台设置页「取消归档」恢复'
      ],
      okText: '归档',
      cancelText: '取消'
    }).then(function (go) {
      if (!go) { busy = false; return; }
      run();
    }).catch(function (err) {
      busy = false;
      wbWarn(err);
      toast('确认框没弹出来：' + String((err && err.message) || err), true);
    });
  };

  // 导出：先问 md 还是 zip（附件、子会话只有 zip 里才有），再调主进程
  const exportRow = function (s) {
    if (busy) return;
    const name = convPrettyTitle(s.title);
    const askZip = function () {
      return new Promise(function (resolve) {
        if (typeof window.__wbConfirm !== 'function') { resolve(false); return; }
        window.__wbConfirm({
          kind: 'info',
          icon: 'export',
          title: '「' + name + '」导出成什么？',
          message: 'Markdown（.md）适合收藏 / 贴到别处；zip（原始日志 + 附件 + 子会话）适合留档。',
          okText: 'zip',
          cancelText: 'Markdown',
          hint: '两个都会落到会话导出目录，导出完可以直接打开目录。'
        }).then(function (go) { resolve(!!go); }).catch(function () { resolve(false); });
      });
    };
    askZip().then(function (zip) {
      busy = true;
      status.textContent = '正在导出…';
      status.classList.remove('bad');
      return Promise.resolve(api.exportMainSession(s.id, { format: zip ? 'zip' : 'md' })).then(function (r) {
        busy = false;
        status.textContent = '';
        if (!r || !r.ok) { toast('导出失败：' + ((r && r.err) || '未知原因'), true); return; }
        toast('已导出「' + name + '」→ ' + r.file, false, 9000);
        if (typeof api.openSessionExportDir === 'function') {
          try { api.openSessionExportDir(r.dir); } catch (e) { wbWarn(e); }
        }
      }).catch(function (err) {
        busy = false;
        status.textContent = '';
        toast('导出失败：' + String((err && err.message) || err), true);
      });
    });
  };

  // 永久删除：先预览（几份文件 / 多大 / 有没有缓存），再两步确认；主进程删前自动导出一份 md 当备份
  const removeRow = function (s) {
    if (busy) return;
    if (typeof api.removePreviewMainSession !== 'function' || typeof api.removeMainSession !== 'function') {
      toast('主进程还是旧的：重启工作台后再删', true);
      return;
    }
    const name = convPrettyTitle(s.title);
    busy = true;
    status.textContent = '正在核对这条对话的落点…';
    Promise.resolve(api.removePreviewMainSession(s.id)).then(function (p) {
      busy = false;
      status.textContent = '';
      if (!p || !p.ok) { toast('删不了：' + ((p && p.err) || '未知原因'), true); return; }
      const sizeTxt = p.bodyBytes ? sizeText(p.bodyBytes) : '没有正文文件';
      const lines = [
        '会删：正文目录 ' + (p.bodyFiles || 0) + ' 个文件（' + sizeTxt + '）' + (p.cache ? ' + 投影缓存' : '') + ' + 索引里的登记。',
        '删之前会自动导出一份 Markdown 放在会话导出目录，导出失败就不删。',
        '这条对话的消息、附件引用会一起消失，工作台里不可恢复。'
      ];
      const go = function () {
        busy = true;
        status.textContent = '正在删除…';
        Promise.resolve(api.removeMainSession(s.id, { confirm: true })).then(function (r) {
          busy = false;
          status.textContent = '';
          if (!r || !r.ok) { toast('删除失败：' + ((r && r.err) || '未知原因'), true); return; }
          const warn = r.stillListed ? '（引擎里还有句柄，重启工作台后彻底消失）' : '';
          toast('已删除「' + name + '」' + warn + '；备份：' + (r.backup || '无'), false, 12000);
          fill();
        }).catch(function (err) {
          busy = false;
          status.textContent = '';
          toast('删除失败：' + String((err && err.message) || err), true);
        });
      };
      if (typeof window.__wbConfirm !== 'function') {
        let g = false;
        try { g = window.confirm('永久删除「' + name + '」？\n\n' + lines.join('\n')); } catch (e) { wbWarn(e); }
        if (g) go();
        return;
      }
      busy = true;
      window.__wbConfirm({
        kind: 'danger',
        icon: 'trash',
        title: '永久删除「' + name + '」？',
        message: '删除后工作台里不可恢复，动手前会先自动备份。',
        points: lines,
        hint: '备份是 Markdown，留不住附件；要连附件一起带走，先用 zip 导出。',
        okText: '永久删除',
        cancelText: '取消'
      }).then(function (ok) {
        busy = false;
        if (ok) go();
      }).catch(function (err) {
        busy = false;
        wbWarn(err);
        toast('确认框没弹出来：' + String((err && err.message) || err), true);
      });
    }).catch(function (err) {
      busy = false;
      status.textContent = '';
      toast('核对失败：' + String((err && err.message) || err), true);
    });
  };

  addBtn.addEventListener('click', function () {    if (busy) return;
    busy = true;
    addBtn.disabled = true;
    addBtn.textContent = '新建中…';
    status.textContent = '正在新建对话（引擎要建一条空会话，几秒）…';
    status.classList.remove('bad');
    Promise.resolve(newMainConversation(true)).then(function (r) {
      busy = false;
      addBtn.disabled = false;
      addBtn.textContent = '＋ 新建';
      if (!r) { status.textContent = ''; return; }
      if (!r.ok) {
        toast('新建对话失败：' + (r.err || '未知原因'), true);
        status.textContent = '';
        return;
      }
      toast('已新建对话「' + convPrettyTitle(r.title || '') + '」' + ((r.warnings && r.warnings.length) ? ' · ' + r.warnings.join('；') : ''), false, 6000);
      status.textContent = '';
      setTimeout(function () { fill(); }, 600);
    }).catch(function (err) {
      busy = false;
      addBtn.disabled = false;
      addBtn.textContent = '＋ 新建';
      toast('新建对话失败：' + String((err && err.message) || err), true);
      status.textContent = '';
    });
  });

  fill();
  timer = setInterval(function () { if (!busy) fill(); }, 30000);
  return function () { try { clearInterval(timer); } catch (e) { /* 可静默：清理定时器失败，无补救动作 */ } };
};
