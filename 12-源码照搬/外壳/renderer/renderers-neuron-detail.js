// 渲染分区 · neuron 详情（从 renderers-neuron.js 拆出 · 2026-12-07）
// 节点详情卡 + 项目记忆下钻列表；只读展示，打开路径交给异常清单工厂。
// 顶层只声明 function（⟳ 热重载会重复执行本文件，const/let 会重复声明报错）。
function createNeuronDetail(ctx) {
  const OPEN = ctx.OPEN
  const detail = ctx.detail
  const stat = ctx.stat
  const nodes = ctx.nodes
  const edges = ctx.edges
  const PROFILE_NAME = ctx.PROFILE_NAME
  const EDGE_LABEL = ctx.EDGE_LABEL
  const el = ctx.el
  const wbWarn = ctx.wbWarn
  const load = ctx.load
  const anomToast = ctx.anomToast
  const openPathOf = ctx.openPathOf

  function openNode(n) {
    var p = n && (n.path || (n.paths && n.paths[0]));
    if (!p) { stat.textContent = '这个节点没有路径'; return; }
    var APP = (window.app && window.app.app) || null;
    var isDir = !!n.isDir || /[\\/]$/.test(p) || !/\.[A-Za-z0-9]{1,6}$/.test(p);
    // 2026-11-14：路径已经不在时不再硬打开（会弹系统错误框），改为定位到它所在的目录，并留一句真原因
    if (n.missing) {
      var parent = String(p).replace(/[\\/][^\\/]*$/, '');
      if (parent && parent !== p) openPathOf(parent, true);
      anomToast('这个路径不存在（' + p + '）—— 已打开它所在的目录；要修去点顶部「⛔ 路径失效」', true, 9000);
      return;
    }
    if (isDir) {
      if (APP && APP.openPath) {
        Promise.resolve(APP.openPath(p)).then(function (r) { if (r && r.ok === false) stat.textContent = '打不开：' + (r.error || ''); });
        return;
      }
    }
    if (OPEN) {
      Promise.resolve(OPEN(p)).then(function (r) {
        if (r && r.ok === false) {
          if (APP && APP.openPath) Promise.resolve(APP.openPath(p)).then(function (r2) { if (r2 && r2.ok === false) stat.textContent = '打不开：' + (r2.error || ''); });
          else stat.textContent = '打不开：' + (r.error || '');
        }
      });
      return;
    }
    if (APP && APP.openPath) { Promise.resolve(APP.openPath(p)); return; }
    stat.textContent = '这个版本没有打开通道';
  }

  function showDetail(n) {
    if (!n) { detail.classList.remove('on'); return; }
    detail.innerHTML = '';
    var headText = (n.kind === 'memdoc' && (n.full || n.title))
      ? String(n.full || n.title)
      : (n.label + (n.title ? (' · ' + n.title) : ''));
    var t = el('div', 'kneu-dt', headText);
    detail.appendChild(t);
    if (n.kind === 'petal') {
      if (n.fixed) {
        detail.appendChild(el('div', 'kneu-ds', '她是谁 = 设置.json 的人格卡（身份 / 性格 / 说话 / 反应 / 在意 / 绝不…）'));
        detail.appendChild(el('div', 'kneu-ds', '只读摘要；要改去桌宠设置，图上不改正文'));
      } else {
        detail.appendChild(el('div', 'kneu-ds', '人格瓣：' + (n.base || n.label) + ' · ' + (n.count || 0) + ' 条'));
        detail.appendChild(el('div', 'kneu-ds', '双击人格核进去，页签里逐条看'));
      }
    }
    if (n.kind === 'area' && n.profile) {
      detail.appendChild(el('div', 'kneu-ds', '记忆档型：' + (PROFILE_NAME[n.profile] || n.profile)
        + (n.entryCount ? (' · ' + n.entryCount + ' 条') : '')));
    }
    if (n.region) detail.appendChild(el('div', 'kneu-ds', n.region));
    if (n.owner) detail.appendChild(el('div', 'kneu-ds', '归属：' + n.owner + (n.status && n.status !== 'active' ? (' · 状态：' + n.status) : '')));
    if (n.kind === 'memdoc') {
      detail.appendChild(el('div', 'kneu-ds', '记忆分类：' + n.cat + (n.date ? (' · ' + n.date) : '')
        + (n.status === 'open' ? ' · 未办' : '') + (n.archived ? ' · 留档' : '')));
      if (n.person || n.channel) detail.appendChild(el('div', 'kneu-ds', '人物 / 通道：' + [n.person, n.channel].filter(Boolean).join(' · ')));
      if (n.summary) detail.appendChild(el('div', 'kneu-dp', '摘要：' + n.summary));
      if (n.theme) detail.appendChild(el('div', 'kneu-ds', '主题：' + n.theme));
    }
    if (n.kind === 'memdoc' && n.tags && n.tags.length) detail.appendChild(el('div', 'kneu-ds', '标签：' + n.tags.slice(0, 4).join(' / ')));
    if (n.kind === 'topic') {
      detail.appendChild(el('div', 'kneu-ds', '共享主题 · 挂在 ' + (n.topicScenes || 0) + ' 个场景上（分 ' + (n.score || 0).toFixed(1) + '）'));
      if (n.sampleA) detail.appendChild(el('div', 'kneu-dp', '例 · ' + String(n.sampleA).slice(0, 46)));
      if (n.sampleB) detail.appendChild(el('div', 'kneu-dp', '　　' + String(n.sampleB).slice(0, 46)));
    }
    if (n.kind === 'area') {
      if (n.entryCount) detail.appendChild(el('div', 'kneu-ds', '分条记忆：' + n.entryCount + ' 条（双击下钻：页签 → 条目）'));
      else if (n.hasIndex) detail.appendChild(el('div', 'kneu-ds', '索引已就绪 · 还没有条目（空白是真实状态，不是坏）'));
      else {
        // 2026-11-14：这里原来写「先 node 工具\scene-memory.mjs 索引 --场景 X」—— 在面板里教人敲命令，等于没入口
        detail.appendChild(el('div', 'kneu-ds', '还没有分条索引（点下面的按钮就地建，不碰正文）'));
        var bIdx = el('button', 'kneu-btn', '⚙ 建这个场景的分条索引');
        bIdx.type = 'button';
        bIdx.title = 'node 工具\\scene-memory.mjs 索引 --场景 "' + (n.scene || '') + '"';
        bIdx.addEventListener('click', function (ev) {
          ev.stopPropagation();
          var api = (window.app && window.app.feature) || null;
          if (!api || typeof api.run !== 'function') { anomToast('这个宿主没有功能台（重启一次工作台）', true, 8000); return; }
          bIdx.disabled = true; bIdx.textContent = '建索引中…';
          Promise.resolve(api.run('scene-mem-index', 'one', { scene: n.scene || '' })).then(function (r) {
            bIdx.disabled = false;
            if (r && r.ok) { bIdx.textContent = '✓ 已建，正在重读'; anomToast('分条索引已建好', false, 5000); setTimeout(function () { try { load(); } catch (e) { wbWarn(e, 'neuron.reload') } }, 400); }
            else { bIdx.textContent = '⚙ 建这个场景的分条索引'; anomToast('建索引没成：' + ((r && (r.message || r.reason)) || '看功能台那张卡的输出'), true, 9000); }
          }).catch(function (e) { bIdx.disabled = false; bIdx.textContent = '⚙ 建这个场景的分条索引'; wbWarn(e, 'neuron.index'); anomToast('建索引没成：' + ((e && e.message) || e), true, 9000) });
        });
        detail.appendChild(bIdx);
      }
    }
    // 路径已失效的节点：给「打开所在目录 / 复制路径」，而不是只刷一行红字
    if (n.missing && n.path) {
      detail.appendChild(el('div', 'kneu-anom-why', '⛔ 这个路径已经不在：' + n.path));
      var actsM = el('div', 'kneu-anom-acts');
      var bDirM = el('button', 'kneu-btn', '📂 打开所在目录');
      bDirM.type = 'button';
      bDirM.addEventListener('click', function (ev) {
        ev.stopPropagation();
        openPathOf(String(n.path).replace(/[\\/][^\\/]*$/, ''), true);
      });
      var bCpM = el('button', 'kneu-btn', '⧉ 复制路径');
      bCpM.type = 'button';
      bCpM.addEventListener('click', function (ev) {
        ev.stopPropagation();
        try { navigator.clipboard.writeText(String(n.path)); bCpM.textContent = '✓ 已复制'; } catch (e) { wbWarn(e, 'neuron.copy') }
      });
      actsM.appendChild(bDirM); actsM.appendChild(bCpM);
      detail.appendChild(actsM);
    }
    if (n.kind === 'project') {
      detail.appendChild(el('div', 'kneu-ds', n.docCount
        ? ('项目记忆 ' + n.docCount + ' 篇 · 分类 ' + (n.docCatN || 0) + ' 个'
          + (n.freshAt ? (' · 最近 ' + n.freshAt) : '') + '（双击进入分类 → 文档）')
        : '双击进入项目记忆（分类 → 文档）'));
    }
    if (n.kind === 'promem') {
      detail.appendChild(el('div', 'kneu-ds', '项目记忆 ' + n.docCount + ' 篇 · 分类 ' + (n.catCount || 0) + ' 个'
        + (n.freshAt ? (' · 最近 ' + n.freshAt) : '')));
      detail.appendChild(el('div', 'kneu-ds', '双击进入「分类 → 文档」；全局只画这一枚入口，文档不铺开'));
    }
    (n.paths && n.paths.length ? n.paths : [n.path]).filter(Boolean).forEach(function (pp) {
      detail.appendChild(el('div', 'kneu-dp', pp));
    });
    if (n.aliases && n.aliases.length) detail.appendChild(el('div', 'kneu-ds', '别名：' + n.aliases.join(' / ')));
    if (n.kind === 'chain' && n.recent && n.recent.length) {
      detail.appendChild(el('div', 'kneu-ds', '共 ' + n.total + ' 段 · 最近：'));
      n.recent.forEach(function (e) {
        detail.appendChild(el('div', 'kneu-dp', e.coord + '  ' + String(e.title || '').slice(0, 26)));
      });
    }
    if (n.dsInfo) {
      if (n.dsInfo.count) detail.appendChild(el('div', 'kneu-ds', '数量：' + n.dsInfo.count));
      if (n.dsInfo.caveat) detail.appendChild(el('div', 'kneu-ds', '说明：' + n.dsInfo.caveat));
      if (n.dsInfo.index) detail.appendChild(el('div', 'kneu-dp', n.dsInfo.index));
    }
    if (n.isDir) detail.appendChild(el('div', 'kneu-ds', '（目录 · 里面按主题分文件）'));
    else if (n.size) detail.appendChild(el('div', 'kneu-ds', '约 ' + (n.size > 1024 ? (n.size / 1024).toFixed(1) + ' KB' : n.size + ' 字节')));
    if (n.missing) detail.appendChild(el('div', 'kneu-ds', '⛔ 文件不存在（路径已失效）：' + (n.path || '')));
    // 关系（2026-10-27 审计⑤：边原来只有颜色，这里写清"这条线是什么意思"）
    var relMap = {};
    var byIdD = {};
    nodes.forEach(function (x) { byIdD[x.id] = x; });
    edges.forEach(function (e2) {
      if (e2.a !== n.id && e2.b !== n.id) return;
      var o = byIdD[(e2.a === n.id) ? e2.b : e2.a];
      if (!o) return;
      var k = EDGE_LABEL[e2.kind] || e2.kind;
      (relMap[k] = relMap[k] || []).push(o.label);
    });
    Object.keys(relMap).forEach(function (k) {
      detail.appendChild(el('div', 'kneu-ds', k + '（' + relMap[k].length + '）：' + relMap[k].slice(0, 6).join('、') + (relMap[k].length > 6 ? ' …' : '')));
    });
    // 底部动作（2026-11-13 修）：主题 / 分类 / 核心是运行时派生节点，没有对应文件。
    //   原来一律渲染「打开文件」，点了只提示"没有路径"——像在骗用户。现在按节点类型分流。
    var p0 = n.path || (n.paths && n.paths[0]) || '';
    var row = el('div', 'kneu-drow');
    if (p0) {
      var asDir = !!n.isDir || n.kind === 'area' || n.kind === 'core';
      var bOpen = el('button', 'kneu-btn', asDir ? '📂 打开目录' : '📂 打开文件');
      bOpen.type = 'button';
      bOpen.addEventListener('click', function (ev) { ev.stopPropagation(); openNode(n); });
      var bReveal = el('button', 'kneu-btn', '🗂 资源管理器定位');
      bReveal.type = 'button';
      bReveal.addEventListener('click', function (ev) {
        ev.stopPropagation();
        var APP = (window.app && window.app.app) || null;
        if (APP && APP.revealPath) Promise.resolve(APP.revealPath(p0)).then(function (r) { if (r && r.ok === false) stat.textContent = '定位失败：' + (r.error || ''); });
        else stat.textContent = '这个版本没有定位通道';
      });
      var bCopy = el('button', 'kneu-btn', '⧉ 复制路径');
      bCopy.type = 'button';
      bCopy.addEventListener('click', function (ev) {
        ev.stopPropagation();
        try { navigator.clipboard.writeText(p0); bCopy.textContent = '✓ 已复制'; } catch (e) { wbWarn(e) }
      });
      row.appendChild(bOpen); row.appendChild(bReveal); row.appendChild(bCopy);
    } else {
      detail.appendChild(el('div', 'kneu-ds', '运行时派生节点：没有对应文件（由图上的条目实时算出，不落盘）'));
    }
    // 主题节点没有文件，但它的两端条目是真实文件 ⇒ 给两个"来源条目"入口
    if (n.kind === 'topic') {
      [{ p: n.samplePathA, t: n.sampleA }, { p: n.samplePathB, t: n.sampleB }].forEach(function (s, si) {
        if (!s.p) return;
        var b = el('button', 'kneu-btn', '📄 来源条目 ' + (si + 1));
        b.type = 'button';
        b.title = String(s.t || '');
        b.addEventListener('click', function (ev) { ev.stopPropagation(); openNode({ path: s.p, isDir: false }); });
        row.appendChild(b);
      });
    }
    if (row.childNodes.length) detail.appendChild(row);
    detail.classList.add('on');
  }

  return { openNode: openNode, showDetail: showDetail }
}
