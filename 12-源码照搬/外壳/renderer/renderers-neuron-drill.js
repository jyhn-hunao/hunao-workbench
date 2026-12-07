// 渲染分区 · neuron 下钻（从 renderers-neuron.js 拆出 · 2026-12-07）
// 人格核 + 四瓣布局、项目/场景两级下钻与页签；视图状态留在主文件，本工厂通过 state/getView 读写。
// 顶层只声明 function（⟳ 热重载会重复执行本文件，const/let 会重复声明报错）。
function createNeuronDrill(ctx) {
  const state = ctx.state
  const nodes = ctx.nodes
  const edges = ctx.edges
  const stat = ctx.stat
  const detail = ctx.detail
  const anom = ctx.anom
  const crumb = ctx.crumb
  const crumbText = ctx.crumbText
  const crumbBack = ctx.crumbBack
  const tabs = ctx.tabs
  const legend = ctx.legend
  const PROFILE_NAME = ctx.PROFILE_NAME
  const el = ctx.el
  const wbWarn = ctx.wbWarn
  const readText = ctx.readText
  const heatOf = ctx.heatOf
  const shortLabelOf = ctx.shortLabelOf
  const memFullPath = ctx.memFullPath
  const pagesOfScene = ctx.pagesOfScene
  const refitZoom = ctx.refitZoom
  const pick = ctx.pick
  const pos = ctx.pos
  const openNode = ctx.openNode
  const load = ctx.load
  const getView = ctx.getView
  const setView = ctx.setView
  const clearSelHover = ctx.clearSelHover
  const setBornAt = ctx.setBornAt

  function decoratePersona() {
    var p = nodes.filter(function (n) { return n.kind === 'area' && n.profile === 'persona'; })[0];
    if (!p) return;
    p.group = 'persona';
    p.r = 15;
    var rows = p.entries || [];
    function cnt(k, onlyOpen) {
      return rows.filter(function (e) {
        if (e.kind !== k) return false;
        return onlyOpen ? e.status === 'open' : !e.archived;
      }).length;
    }
    var petals = [
      { id: 'petal-who', label: '她是谁', n: 0, fixed: true },
      { id: 'petal-long', label: '记得的事', n: cnt('记忆') },
      { id: 'petal-talk', label: '聊过什么', n: cnt('对话') },
      { id: 'petal-todo', label: '答应没办', n: cnt('待办', true) }
    ];
    var whoNode = null;
    petals.forEach(function (x) {
      var nd = {
        id: x.id, label: x.fixed ? x.label : (x.label + ' ' + x.n), base: x.label, fixed: !!x.fixed,
        kind: 'petal', group: 'persona', r: 7.5, path: '', size: 0, parent: p.id, count: x.n, heat: 0.6
      };
      nodes.push(nd);
      if (x.fixed) whoNode = nd;
      edges.push({ a: p.id, b: x.id, kind: 'petal' });
    });
    // 「她是谁」的块数不手写：向桌宠设置要真实的人格卡（身份/性格/说话/反应/在意/绝不…）
    var PETA = (window.app && window.app.pet) || null;
    if (whoNode && PETA && typeof PETA.settingsGet === 'function') {
      Promise.resolve(PETA.settingsGet()).then(function (r) {
        var pn = r && r.settings && r.settings.persona;
        if (!pn) return;
        var n = Object.keys(pn).filter(function (k) {
          return typeof pn[k] === 'string' && pn[k] && !/^(name|selfName|proactive)$/.test(k);
        }).length;
        if (!n) return;
        whoNode.count = n;
        whoNode.label = '她是谁 ' + n;
      }).catch(function () { /* 读不到就只显示「她是谁」，不猜数字 */ });
    }
    p.entryCount = rows.length;
  }

  // 瓣的位置：核在中间，四瓣均匀套在环上（力导向之后覆盖，保证是"核 + 瓣"）
  function layoutPetals() {
    var p = nodes.filter(function (n) { return n.kind === 'area' && n.profile === 'persona'; })[0];
    if (!p) return;
    var petals = nodes.filter(function (n) { return n.kind === 'petal'; });
    petals.forEach(function (pt, i) {
      var a = (i / Math.max(1, petals.length)) * Math.PI * 2 - Math.PI / 2;
      var R = 62;
      pt.x = p.x + Math.cos(a) * R;
      pt.z = p.z + Math.sin(a) * R;
      pt.y = p.y + (i % 2 ? -12 : 12);
    });
  }

  function drillLayout() {
    var proj = nodes.filter(function (n) { return n.kind === 'drillproj'; })[0];
    var cats = nodes.filter(function (n) { return n.kind === 'memcat'; });
    var docs = nodes.filter(function (n) { return n.kind === 'memdoc'; });
    if (proj) { proj.x = 0; proj.y = 0; proj.z = 0; proj.r = 14; }
    var R1 = 175, R2 = 300;
    cats.forEach(function (c, i) {
      var t = (i / Math.max(1, cats.length)) * Math.PI * 2 - Math.PI / 2;
      c.x = Math.cos(t) * R1; c.z = Math.sin(t) * R1; c.y = (i % 2 ? 16 : -16); c.r = 9;
    });
    var per = {};
    docs.forEach(function (d) {
      var c = cats.filter(function (x) { return x.cat === d.cat; })[0];
      if (!c) return;
      var k = per[d.cat] = (per[d.cat] || 0);
      per[d.cat]++;
      // 扇形铺开：每圈 7 个，多了往外再排一圈（程序开发 40 篇时不再挤成一根线）
      var ring = Math.floor(k / 7), slot = k % 7;
      var ang = Math.atan2(c.z, c.x) + (slot - 3) * 0.16 + ring * 0.10;
      var rad = R2 + ring * 30;
      d.x = Math.cos(ang) * rad; d.z = Math.sin(ang) * rad;
      d.y = c.y + (slot % 3 - 1) * 18;
      d.r = 4.6;
    });
    refitZoom();          // 下钻视角也要铺满（全局的 fitZoom 是按全局图算的）
  }

  function enterDrill(p) {
    if (!p || p.kind !== 'project') return;
    var idxPath = p.memoryIndex || (p.memoryRoot ? (p.memoryRoot + '\\memory\\_索引.json') : '');
    if (!idxPath) { stat.textContent = '这个项目没有登记记忆索引（项目.json 的 memoryIndex）'; return; }
    stat.textContent = '读取项目记忆…';
    readText(idxPath).then(function (txt) {
      var data = null;
      try { data = txt ? JSON.parse(txt) : null; } catch (e) { data = null; }
      if (!data || !Array.isArray(data.docs) || !data.docs.length) {
        stat.textContent = '⚠ 没有记忆或索引为空：' + idxPath + '（先 node 工具\\memory.mjs init --project "<根>"）';
        return;
      }
      var memRoot = p.memoryRoot || '';
      var nd = [], ed = [];
      nd.push({ id: 'drill-proj', label: p.label, kind: 'drillproj', group: 'project', r: 14, path: p.path, memoryRoot: memRoot, memoryIndex: idxPath, size: 0 });
      var byCat = {};
      data.docs.forEach(function (d) { (byCat[d.category] = byCat[d.category] || []).push(d); });
      var cats = Object.keys(byCat).sort();
      cats.forEach(function (cat, ci) {
        var cid = 'drill-cat-' + cat;
        nd.push({
          id: cid, label: cat + ' ' + byCat[cat].length, kind: 'memcat', group: 'memory', r: 9,
          path: memRoot ? (memRoot + '\\memory\\' + cat) : '', cat: cat, count: byCat[cat].length, size: 0
        });
        ed.push({ a: 'drill-proj', b: cid, kind: 'memory' });
        byCat[cat].forEach(function (d, di) {
          var did = 'drill-doc-' + ci + '-' + di;
          nd.push({
            id: did, label: String(d.title || d.path || '').slice(0, 22), kind: 'memdoc', group: 'doc', r: 4.6,
            path: memRoot ? (memRoot + '\\memory\\' + String(d.path || '').replace(/\//g, '\\')) : '',
            title: d.title, date: d.date, cat: cat, size: 0
          });
          ed.push({ a: cid, b: did, kind: 'doc' });
        });
      });
      state.savedView = getView();
      state.drill = p.id;
      nodes.length = 0; nd.forEach(function (x) { nodes.push(x); });
      edges.length = 0; ed.forEach(function (x) { edges.push(x); });
      var deg = {};
      edges.forEach(function (e) { deg[e.a] = (deg[e.a] || 0) + 1; deg[e.b] = (deg[e.b] || 0) + 1; });
      nodes.forEach(function (n) { n.deg = deg[n.id] || 0; });
      drillLayout();
      clearSelHover(); detail.classList.remove('on');
      crumbText.textContent = '记忆神经元 › ' + p.label + ' · ' + data.docs.length + ' 篇';
      crumb.style.display = 'flex';
      stat.textContent = '下钻 · ' + p.label + ' · 分类 ' + cats.length + ' · 文档 ' + data.docs.length + '（空白双击 / ESC 返回）';
      setBornAt(performance.now());
    });
  }

  // ---------- 场景记忆下钻（2026-11-13） ----------
  //   双击场景节点 → 读 <场景>\_索引.json → 场景 / 分类（决策·坑·通知·记忆）/ 条目；
  //   条目就是「今天写的那几条」，全局视图只看得到场景，下钻才展开分条 —— 两级切换，别一次糊满屏。
  // 记忆条目的真实路径：索引里的 path 可能是相对场景目录，也可能是 data\*.json 的绝对路径

  function paintTabs() {
    tabs.innerHTML = '';
    if (state.drillPages.length <= 1) { tabs.classList.remove('on'); return; }
    tabs.classList.add('on');
    state.drillPages.forEach(function (pg) {
      var b = el('button', 'kneu-tab', pg.label);
      b.type = 'button';
      b.addEventListener('click', function (ev) { ev.stopPropagation(); showPage(pg.key); });
      pg.btn = b;
      tabs.appendChild(b);
    });
  }

  function showPage(key) {
    state.drillPageKey = key;
    state.drillPages.forEach(function (pg) { if (pg.btn) pg.btn.classList.toggle('on', pg.key === key); });
    var pg = state.drillPages.filter(function (x) { return x.key === key; })[0];
    var rows = pg ? pg.items : [];
    var nd = [], ed = [];
    nd.push({
      id: 'drill-scene', label: state.drillScene.label, kind: 'drillproj',
      group: state.drillScene.group || 'persona', r: 14,
      path: state.drillScene.memDir, isDir: true, size: 0, heat: state.drillScene.heat,
      profile: state.drillProfile, entryCount: state.drillScene.entryCount || 0
    });
    rows.forEach(function (e, i) {
      var h = heatOf(String(e.date || ''));
      var did = 'drill-doc-' + i;
      var ttl = String(e.displayTitle || e.title || '');
      var generic = e.kind === '对话' && ttl.indexOf('通道对话') >= 0 && e.summary;
      nd.push({
        id: did, label: shortLabelOf(e), kind: 'memdoc',
        group: e.kind === '人物' ? 'content' : (e.kind === '记录' ? 'ops' : 'doc'), r: 4.2 + h * 2.2,
        path: memFullPath(state.drillScene.memDir, e.rawPath || e.path),
        full: generic ? String(e.summary) : ttl, title: String(e.title || ''),
        date: String(e.date || ''), cat: String(e.kind || ''), tags: Array.isArray(e.tags) ? e.tags : [],
        summary: generic ? '' : String(e.summary || ''), channel: String(e.channel || ''), person: String(e.person || ''),
        status: String(e.status || ''), archived: !!e.archived, size: 0, heat: heatOf(String(e.date || '')),
        theme: String(e.theme || '')
      });
      ed.push({ a: 'drill-scene', b: did, kind: 'doc' });
    });
    nodes.length = 0; nd.forEach(function (x) { nodes.push(x); });
    edges.length = 0; ed.forEach(function (x) { edges.push(x); });
    var deg = {};
    edges.forEach(function (e) { deg[e.a] = (deg[e.a] || 0) + 1; deg[e.b] = (deg[e.b] || 0) + 1; });
    nodes.forEach(function (n) { n.deg = deg[n.id] || 0; });
    drillPageLayout();
    clearSelHover(); detail.classList.remove('on');
    crumbText.textContent = '记忆神经元 › ' + state.drillScene.label + ' › ' + (pg ? pg.label : '（还没有条目）');
    crumb.style.display = 'flex';
    stat.textContent = '下钻 · ' + state.drillScene.label + ' · ' + (PROFILE_NAME[state.drillProfile] || state.drillProfile)
      + (pg ? (' · ' + pg.label) : ' · 还没有条目（空白双击 / ESC 返回）');
    anom.classList.remove('on');
    setBornAt(performance.now());
  }

  function drillPageLayout() {
    var c = nodes.filter(function (n) { return n.kind === 'drillproj'; })[0];
    if (c) { c.x = 0; c.y = 0; c.z = 0; c.r = 14; }
    var docs = nodes.filter(function (n) { return n.kind === 'memdoc'; });
    var per = 8, R = 165;
    docs.forEach(function (d, i) {
      var ring = Math.floor(i / per), slot = i % per;
      var inRing = Math.min(per, docs.length - ring * per);
      var ang = (slot / Math.max(1, inRing)) * Math.PI * 2 + ring * 0.55 - Math.PI / 2;
      var rad = R + ring * 58;
      d.x = Math.cos(ang) * rad; d.z = Math.sin(ang) * rad;
      d.y = (ring % 2 ? 24 : -24) + (slot % 3 - 1) * 8;
    });
    refitZoom();
  }

  function enterSceneDrill(p, keepKey) {
    if (!p || p.kind !== 'area' || !p.sceneIndex) return;
    stat.textContent = '读取场景记忆索引…';
    readText(p.sceneIndex).then(function (txt) {
      var data = null;
      try { data = txt ? JSON.parse(txt) : null; } catch (e) { data = null; }
      if (!data || !Array.isArray(data.entries)) {
        stat.textContent = '⚠ 这个场景还没有分条索引：' + p.sceneIndex
          + '（先 node 工具\\scene-memory.mjs 索引 --场景 "' + (p.scene || p.label) + '"）';
        return;
      }
      var profile = String(data.profile || p.profile || 'meta');
      state.savedView = getView();
      state.drill = p.id;
      state.drillScene = p;
      legend.style.display = 'none';        // 下钻时收窄：图上只留返回 / 页签 / 条目
      state.drillProfile = profile;
      state.drillPages = pagesOfScene(profile, data.entries);
      paintTabs();
      if (!state.drillPages.length) {
        showPage('');
        stat.textContent = '下钻 · ' + p.label + ' · ' + (PROFILE_NAME[profile] || profile)
          + ' · 还没有条目（空白双击 / ESC 返回）';
        return;
      }
      // 后台刷新后回到原来那一页；原来那页没了就回第一页
      var keep = keepKey && state.drillPages.some(function (pg) { return pg.key === keepKey; }) ? keepKey : state.drillPages[0].key;
      showPage(keep);
    });
  }

  function exitDrill() {
    if (!state.drill) return;
    state.drill = null;
    state.drillScene = null; state.drillProfile = ''; state.drillPageKey = ''; state.drillPages = [];
    tabs.classList.remove('on'); tabs.innerHTML = '';
    crumb.style.display = 'none';
    legend.style.display = '';
    if (state.savedView) { setView(state.savedView); state.savedView = null; }
    detail.classList.remove('on');
    load();
  }

  function onDbl(ev) {
    var p2 = pos(ev);
    var n = pick(p2.x, p2.y);
    if (state.drill) {
      if (!n) { ev.stopPropagation(); exitDrill(); return; }
      if (n.kind === 'memdoc') { openNode(n); return; }
      if (n.kind === 'memcat') { stat.textContent = '分类 ' + n.cat + ' · ' + n.count + ' 篇（双击文档节点打开）'; return; }
      return;
    }
    if (n && n.kind === 'area' && n.sceneIndex) { ev.stopPropagation(); enterSceneDrill(n); return; }
    if (n && n.kind === 'promem') {
      // 项目记忆卫星没有自己的下钻：借它挂的那个项目节点走同一套「项目 → 分类 → 文档」
      var pj = nodes.filter(function (x) { return x.id === n.projId; })[0];
      if (pj) { ev.stopPropagation(); enterDrill(pj); }
      return;
    }
    if (n && n.kind === 'project') { ev.stopPropagation(); enterDrill(n); }
  }

  crumbBack.addEventListener('click', function (ev) { ev.stopPropagation(); exitDrill(); });
  function onKey(ev) { if (ev.key === 'Escape' && state.drill) exitDrill(); }

  return {
    decoratePersona: decoratePersona,
    layoutPetals: layoutPetals,
    enterDrill: enterDrill,
    enterSceneDrill: enterSceneDrill,
    exitDrill: exitDrill,
    onDbl: onDbl,
    onKey: onKey
  }
}
