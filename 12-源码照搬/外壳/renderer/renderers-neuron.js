// 渲染分区 · neuron（从 renderers.js 拆出 · 2026-11-27 · M2）
//
// 本组面板：neuron
// 为什么按领域一个文件：renderers.js 已 2.9 万行，改一个面板就是一整文件 diff；
//   同领域的面板一起改、一起 review、一起回滚，比一个类型一个碎文件好找。
//
// ⚠ 本文件**不声明** var renderers = {}（那是 renderers.js 的活），只往上面挂 type；
// ⚠ 顶层声明一律 function，不用 const/let —— ⟳ 会带时间戳重复加载本文件，重复声明会直接报错；
// ⚠ 加载顺序：renderers.js 在前（建对象 + 共享 helper），本文件在后（挂 type）。
//
/* global el, isLightTheme, renderers, wbWarn, createNeuronData, createNeuronPalette, createNeuronDetail, createNeuronAnomalies, createNeuronDrill */
renderers.neuron = (body, meta, head) => {
  body.classList.add('kneu-wrap');
  body.innerHTML = '';

  const F = (window.app && window.app.file) || null;
  const OPEN = (window.app && window.app.topbar && window.app.topbar.open) || null;
  // 根统一 引擎\\场景记忆（2026-10-27 审计②：旧别名 场景项目信息 是 junction，收掉就全断）
  const P = (window.app && window.app.paths) || {};
  const MEM_ROOT = P.memRoot || '';
  const ROOT = MEM_ROOT + '\\_共享记忆';
  const META_DIR = MEM_ROOT;
  const SKILL_DIR = P.skillDir || '<工作台>\\引擎数据\\.dsh\\skills';
  // 技能清单**不硬编码**（2026-10-27 审计①：硬编码 23 漏了 memory / douyin）——运行时列技能目录，这份只当兜底
  const SKILL_FALLBACK = ['gui-workbench', 'harness-dev', 'context-overflow', 'workbuddy', 'webai-offload',
    'new-tools', 'code-dev', 'design-misc', 'pc-cleanup', 'life', 'comfyui',
    'code-video', 'jianying-ai-editor', 'oa-ops', 'your-site', 'self-profile',
    'video-workflow-canvas', 'transparent-flow-video', 'provider-direct', 'host-scan', 'app-packaging',
    'local-pc-control', 'memory', 'douyin'];
  // 边的语义标签（2026-10-27 审计⑤：原来只有颜色，看不出这条线是什么关系）
  const EDGE_LABEL = {
    area: '内核 → 区域', skill: '技能归属（→ owner 场景）', memory: '私有记忆归属',
    project: '项目 owner', dep: '区域互相提及（文本启发式）', chain: '提交链',
    promem: '项目记忆（项目 → 记忆索引）',
    assoc: '共享主题（主题 → 场景）', petal: '人格瓣（她记得什么）',
    source: '数据源', doc: '共享文档'
  };
  // 归口配色：引擎/工具=蓝 · 界面/设计=琥珀 · 内容/业务=绿 · 运维/清理=红
  const GROUP = {
    'dg-dsh': 'engine', 'dg-gui': 'ui', 'code-ai': 'code', 'dz-ai': 'ui', 'site-ai': 'content',
    'wb-ai': 'content', 'oa-ai': 'content', 'vw-ai': 'content', 'life-ai': 'content',
    'mk-chat': 'content', 'pc-ai': 'ops'
  };
  // 2026-11-13：归口色对齐设计令牌（--warn / --ok / --err），不再用自己调的一套近似色
  // 2026-12-03：神经元不再自带一套颜色 —— 全部从皮肤令牌读（skins.js 是唯一真源），
  // 切皮肤 / 切深浅时重画一次，画布、连线、标签、图例整套跟着走。
  // 这里只留透明度 / 半径这类「画法参数」，颜色一个都不写死。
  const GROUP_TOKEN = {
    core: '--accent', engine: '--accent', ui: '--warn', code: '--violet', content: '--ok',
    ops: '--err', skill: '--accent', doc: '--text-dim', project: '--site-accent',
    memory: '--text', source: '--text-dim', chain: '--warn', persona: '--violet'
  };
  const NEURON_PALETTE = createNeuronPalette({ GROUP_TOKEN: GROUP_TOKEN })
  function cssVar(name, fallback) { return NEURON_PALETTE.cssVar(name, fallback) }
  function cssRgb(name, fallback) { return NEURON_PALETTE.cssRgb(name, fallback) }
  function isLightTheme() { return NEURON_PALETTE.isLightTheme() }
  function kcolor(group) { return NEURON_PALETTE.kcolor(group) }
  function kpal() { return NEURON_PALETTE.kpal() }

  // 记忆档型：场景 id → 档型 / 档型 → 显示名（2026-12-03 补定义；此前引用未声明，画到 area 节点会 ReferenceError）
  const PROFILE_BY_ID = {
    pet: 'persona', life: 'life', social: 'channel', 'self-review': 'review',
    'pc-cleanup': 'ops', console: 'ops', 'code-dev': 'ops', memory: 'meta', stock: 'meta'
  };
  const PROFILE_NAME = {
    persona: '人格记忆', life: '生活记忆', review: '复盘记忆',
    channel: '通道记忆', ops: '运维记忆', meta: '元记忆'
  };

  // 项目层（2026-10-26）：不是从记忆里正则猜，而是直接列真实目录（B 盘/项目工程），归属按 area 正文里出现的名字来挂
  const PROJECT_ROOTS = P.projectRoots || [];
  // dg-dsh 审计（2026-10-26）：这 5 个是一级目录但属于「资料/介质夹」，不是项目
  const NON_PROJECTS = ['_项目文件', '产物、素材、内容、方案', '服务器信息', '通用素材', '更新feed'];
  // 私有记忆（2026-10-26，宿主："每个场景的私有记忆连到各自对应的场景"）——
  //   映射照抄 _场景身份索引.md §五「写回点」的权威表，别自己猜文件夹名。
  // 私有记忆兜底表（2026-10-27 审计②）：只补 记忆地图 缺的项；名字统一 场景私有记忆.md、根统一 场景记忆
  const MEM_DIR = MEM_ROOT;
  const CHAIN_DIR = MEM_ROOT + '\\_共享记忆\\提交链';
  const MEMORY_BY_PANEL = {
    'mem-chat': MEM_DIR + '\\记忆\\场景私有记忆.md',
    'life-ai': MEM_DIR + '\\生活\\场景私有记忆.md',
    'dg-dsh': MEM_DIR + '\\DSH·GUI改造\\场景私有记忆.md',
    'dg-gui': MEM_DIR + '\\DSH·GUI改造\\场景私有记忆.md'
  };

  // ---------- 骨架 ----------
  const cv = el('canvas', 'kneu-cv');
  const hud = el('div', 'kneu-hud');
  const stat = el('div', 'kneu-stat', '加载中…');
  const searchWrap = el('div', 'kneu-searchwrap');
  const search = el('input', 'kneu-search');
  search.type = 'search';
  search.placeholder = '搜场景 / 技能 / 文件…';
  searchWrap.appendChild(el('span', 'kneu-searchico', '⌕'));
  searchWrap.appendChild(search);
  hud.appendChild(searchWrap);
  hud.appendChild(stat);
  const btns = el('div', 'kneu-btns');
  const bRot = el('button', 'kneu-btn', '⟳ 自转');
  const bReset = el('button', 'kneu-btn', '⤾ 复位');
  const bMem = el('button', 'kneu-btn', '只看记忆');
  const bFx = el('button', 'kneu-btn', '动效：开');
  bMem.type = 'button';
  bMem.title = '只留：场景 / 私有记忆 / 提交链 / 共享文档（技能·项目·数据源 及它们的连线一起隐藏）';
  const bLabel = el('button', 'kneu-btn', '标签：自动');
  bFx.type = 'button';
  bFx.title = '星点/流光/呼吸的开关（卡就关掉）';
  const bReload = el('button', 'kneu-btn', '↻ 重读');
  bLabel.type = 'button';
  bLabel.title = '节点标签：自动（场景常显、项目近了才显示）→ 全部 → 关';
  bRot.type = bReset.type = bReload.type = 'button';
  btns.appendChild(bRot); btns.appendChild(bReset); btns.appendChild(bMem); btns.appendChild(bFx); btns.appendChild(bLabel); btns.appendChild(bReload);
  hud.appendChild(btns);
  const detail = el('div', 'kneu-detail');
  const anom = el('div', 'kneu-anom');       // 异常清单抽屉（点顶部的红标打开，2026-11-14）
  const legend = el('div', 'kneu-legend');
  // 项目记忆下钻：面包屑 + 返回（2026-11-11）
  const crumb = el('div', 'kneu-crumb');
  const crumbBack = el('button', 'kneu-btn', '← 返回');
  const crumbText = el('span', 'kneu-crumb-t', '');
  crumb.appendChild(crumbBack); crumb.appendChild(crumbText);
  // 场景下钻的分类页签（2026-11-25）：文字入口常驻，按重要性排，不按字母
  const tabs = el('div', 'kneu-tabs');
  // 图例点：颜色跟主题走（画布用同一份 kcolor），切主题时 paintLegend() 重刷一遍
  const LEGEND_KEYS = [];
  var legendDots = [];
  [['engine', '引擎/工具'], ['ui', '界面/设计'], ['code', '代码'], ['content', '内容/业务'], ['ops', '运维/清理'], ['persona', '人格'], ['project', '项目'], ['memory', '私有记忆'], ['chain', '提交链'], ['source', '数据源'], ['skill', '技能'], ['doc', '共享文档']]
    .forEach(function (p) {
      var it = el('span', 'kneu-lg');
      var dot = el('i', 'kneu-dot');
      dot.style.background = kcolor(p[0]);
      LEGEND_KEYS.push(p[0]);
      legendDots.push(dot);
      it.appendChild(dot);
      it.appendChild(document.createTextNode(p[1]));
      legend.appendChild(it);
    });
  var legendTheme = null;
  function paintLegend() {
    for (var li = 0; li < legendDots.length; li++) {
      legendDots[li].style.background = kcolor(LEGEND_KEYS[li]);
    }
    legendTheme = isLightTheme();
  }
  body.appendChild(cv);
  body.appendChild(hud);
  body.appendChild(detail);
  body.appendChild(anom);
  body.appendChild(legend);
  body.appendChild(crumb);
  body.appendChild(tabs);

  // ---------- 状态 ----------
  const nodes = [];        // {id,label,kind,group,path,size,x,y,z,r,deg,hover}
  const edges = [];        // {a,b,kind}
  // 异常清单数据（每次 load 重算）：点顶部「悬空边 / 路径失效 / 孤立」红标时展开给人看
  var anomData = { dangling: [], depSkip: [], missing: [], lone: [], areaIdByLabel: {} };
  let ry = -0.35, rx = 0.18, zoom = 1.42;
  var fitZoom = 1.42;   // 力导向布置算出的「铺满面板」焦距（复位按它，不再写死 1.42）
  var nAssoc = 0;       // 联想边条数（2026-11-13：主题 → 场景 的边，stat 里报数）
  var nTopics = 0;      // 主题节点数（一个主题可挂多个场景 ⇒ 一对多/多对一）
  let hover = null, sel = null, auto = true, disposed = false, raf = 0, last = 0;
  // 下钻状态（2026-12-07 拆出下钻工厂后集中放这里）：drill = 当前下钻的项目节点 id（null = 全局视图）
  var DRILL_STATE = { drill: null, savedView: null, drillPages: [], drillPageKey: '', drillScene: null, drillProfile: '' };
  var ownerSkill = {};   // skill 节点 id → 面板 id（layout 贴 owner 用）
  let labelMode = 1;   // 1=全部（默认，宿主 2026-10-26：所有点都要有文字标签） 0=自动 2=关
  let fx = true;       // 动效（星点/流光/呼吸）；卡就一键关
  let onlyMem = false; // 只看记忆：只留 内核/场景/私有记忆/提交链/共享文档
  let bornAt = 0;      // 载入时刻（入场动画：整图从中心展开）
  let introBoot = false; // 2026-10-27 宿主：点「↻ 重读」无条件重播一次入场动画（即使动效开关是关的）
  var stars = [];
  function makeStars() {
    stars = [];
    var n = 18;
    for (var i = 0; i < n; i++) {
      stars.push({ x: Math.random() * W, y: Math.random() * H, r: 0.4 + Math.random() * 1.1, ph: Math.random() * 6.28, sp: 0.4 + Math.random() * 1.2 });
    }
  }
  const NEURON_DATA = createNeuronData({
    F: F, P: P, nodes: nodes, edges: edges, wbWarn: wbWarn,
    setNAssoc: function (v) { nAssoc = v }, setNTopics: function (v) { nTopics = v }
  })
  const NEURON_ANOM = createNeuronAnomalies({
    anom: anom, stat: stat, nodes: nodes, ROOT: ROOT, EDGE_LABEL: EDGE_LABEL,
    el: el, wbWarn: wbWarn, load: load,
    getAnomData: function () { return anomData },
    getOpenNode: function () { return NEURON_DETAIL.openNode }
  })
  const NEURON_DETAIL = createNeuronDetail({
    OPEN: OPEN, detail: detail, stat: stat, nodes: nodes, edges: edges,
    PROFILE_NAME: PROFILE_NAME, EDGE_LABEL: EDGE_LABEL, el: el, wbWarn: wbWarn, load: load,
    anomToast: NEURON_ANOM.anomToast, openPathOf: NEURON_ANOM.openPathOf
  })
  function openNode(n) { return NEURON_DETAIL.openNode(n) }
  function showDetail(n) { return NEURON_DETAIL.showDetail(n) }
  function anomToast(m, b, ms) { return NEURON_ANOM.anomToast(m, b, ms) }
  function anomClose() { return NEURON_ANOM.anomClose() }
  function nodeById(id) { return NEURON_ANOM.nodeById(id) }
  function openPathOf(p, d) { return NEURON_ANOM.openPathOf(p, d) }
  function anomRebuild(b) { return NEURON_ANOM.anomRebuild(b) }
  function whyDangling(r) { return NEURON_ANOM.whyDangling(r) }
  function anomOpen(t) { return NEURON_ANOM.anomOpen(t) }

  const NEURON_DRILL = createNeuronDrill({
    state: DRILL_STATE, nodes: nodes, edges: edges,
    stat: stat, detail: detail, anom: anom, crumb: crumb, crumbText: crumbText, crumbBack: crumbBack, tabs: tabs, legend: legend,
    PROFILE_NAME: PROFILE_NAME, el: el, wbWarn: wbWarn,
    readText: readText, heatOf: heatOf, shortLabelOf: shortLabelOf, memFullPath: memFullPath, pagesOfScene: pagesOfScene,
    refitZoom: refitZoom, pick: pick, pos: pos, openNode: openNode, load: load,
    getView: function () { return { ry: ry, rx: rx, zoom: zoom, sel: sel, hover: hover } },
    setView: function (v) { if (!v) return; ry = v.ry; rx = v.rx; zoom = v.zoom; sel = v.sel; hover = v.hover },
    clearSelHover: function () { sel = null; hover = null },
    setBornAt: function (t) { bornAt = t }
  })
  function decoratePersona() { return NEURON_DRILL.decoratePersona() }
  function layoutPetals() { return NEURON_DRILL.layoutPetals() }
  function enterDrill(p) { return NEURON_DRILL.enterDrill(p) }
  function enterSceneDrill(p, k) { return NEURON_DRILL.enterSceneDrill(p, k) }
  function exitDrill() { return NEURON_DRILL.exitDrill() }
  function onDbl(ev) { return NEURON_DRILL.onDbl(ev) }
  function onKey(ev) { return NEURON_DRILL.onKey(ev) }

  function readText(p) { return NEURON_DATA.readText(p) }
  function paintAutoHealth() { return NEURON_DATA.paintAutoHealth() }
  function statSize(p) { return NEURON_DATA.statSize(p) }
  function statOk(p) { return NEURON_DATA.statOk(p) }
  function gramsOf(s) { return NEURON_DATA.gramsOf(s) }
  function heatOf(d) { return NEURON_DATA.heatOf(d) }
  function cleanText(s) { return NEURON_DATA.cleanText(s) }
  function lcsOf(a, b) { return NEURON_DATA.lcsOf(a, b) }
  function buildAssociations() { return NEURON_DATA.buildAssociations() }
  function attachProjectMemory() { return NEURON_DATA.attachProjectMemory() }
  function memFullPath(b, r) { return NEURON_DATA.memFullPath(b, r) }
  function shortLabelOf(e) { return NEURON_DATA.shortLabelOf(e) }
  function pagesOfScene(p, rows) { return NEURON_DATA.pagesOfScene(p, rows) }

  let W = 0, H = 0, dpr = 1, q = '';


  // ---------- 载入数据 ----------
  var lastSceneGen = '';       // 场景目录的 generatedAt：变了说明后台写进了新记忆
  var lastProjSig = '';        // 各项目 memory\_索引.json 的体量签名：变了说明项目记忆新写/重写（2026-11-30）
  var projIdxPaths = [];       // 全局载入时记下的项目记忆索引；下钻期间 nodes 被换掉，巡检仍按这一份
  function load() {
    stat.textContent = '正在读共享记忆…';
    lastProjSig = '';          // 重读后由下一次巡检重建基线，避免自己刚读的新数据又触发一轮重读
    // 重读 = 回到全局视图：页签与下钻状态一起清掉（否则会在旧的页签上重建全局图）
    DRILL_STATE.drill = null;
    DRILL_STATE.drillPages = []; DRILL_STATE.drillPageKey = ''; DRILL_STATE.drillScene = null; DRILL_STATE.drillProfile = '';
    tabs.classList.remove('on'); tabs.innerHTML = '';
    legend.style.display = '';
    crumb.style.display = 'none';
    var oaApi = (window.app && window.app.oa) || null;   // 列目录能力：场景自动扫描 + 项目兜底 + 提交链 都要用
    return Promise.all([readText(ROOT + '\\索引.json'), readText(ROOT + '\\项目.json'), readText(ROOT + '\\记忆地图.json'), readText(ROOT + '\\场景目录.json')]).then(function (both) {
      var txt = both && both[0];
      var projTxt = (both && both[1]) || '';
      var mapTxt = (both && both[2]) || '';
      var sceneRegTxt = (both && both[3]) || '';
      var sceneReg = null;
      try { sceneReg = sceneRegTxt ? JSON.parse(sceneRegTxt) : null; } catch (e) { sceneReg = null; }
      if (sceneReg && sceneReg.generatedAt) lastSceneGen = String(sceneReg.generatedAt);
      var memMap = null;
      try { memMap = mapTxt ? JSON.parse(mapTxt) : null; } catch (e) { memMap = null; }
      var memByPanel = {};
      if (memMap && Array.isArray(memMap.areas)) {
        memMap.areas.forEach(function (a) {
          if (a && a.panel && Array.isArray(a.privateMemory) && a.privateMemory.length) memByPanel[a.panel] = a.privateMemory;
        });
      }
      var reg = null;
      try { reg = projTxt ? JSON.parse(projTxt) : null; } catch (e) { reg = null; }
      var idx = null;
      try { idx = JSON.parse(txt); } catch (e) { idx = null; }
      // 客户包：记忆地图里的相对路径按记忆根解析（不带盘符）
      function __memAbs(mp) {
        if (!mp) return '';
        if (/^[A-Za-z]:/.test(mp)) return mp;
        return MEM_ROOT + '\\' + String(mp).replace(/^引擎[\\/]场景记忆[\\/]/, '');
      }
      var areas = (idx && idx.areas) || [];
      nodes.length = 0; edges.length = 0;
      var core = { id: 'core', label: 'DSH 记忆', kind: 'core', group: 'core', r: 15, path: ROOT, size: 0 };
      nodes.push(core);

      var docs = [
        { id: 'doc-todo', label: '待办', path: META_DIR + '\\_待办.md', ang: 0 },
        { id: 'doc-msg', label: '通知', path: META_DIR + '\\_跨场景通知.md', ang: Math.PI * 0.66 },
        { id: 'doc-conf', label: '冲突', path: ROOT + '\\冲突.md', ang: Math.PI * 1.33 }
      ];
      var jobs = [];

      // 文档节点（放在内核附近）
      docs.forEach(function (d) {
        jobs.push(statSize(d.path).then(function (sz) {
          nodes.push({ id: d.id, label: d.label, kind: 'doc', group: 'doc', path: d.path, size: sz, r: 8 });
          edges.push({ a: 'core', b: d.id, kind: 'doc' });
        }));
      });

      // 2026-11-11：开发场景的「共享记忆」= 编码规范 + 通用规则，挂到 area-cd-ai 上（不单开区域）
      if (areas.some(function (a) { return a.owner === 'cd-ai'; })) {
        [
          { id: 'doc-code-rules', label: '编码规范', path: ROOT + '\\areas\\编码规范.md' },
          { id: 'doc-general-rules', label: '通用规则', path: MEM_ROOT.replace(/[\\\/][^\\\/]+$/, '') + '\\AGENTS.md' }
        ].forEach(function (d) {
          jobs.push(statSize(d.path).then(function (sz) {
            nodes.push({ id: d.id, label: d.label, kind: 'shareddoc', group: 'doc', path: d.path, size: sz, r: 7 });
            edges.push({ a: 'area-cd-ai', b: d.id, kind: 'doc' });
          }));
        });
      }

      // 场景区域节点（2026-11-13 重做）：
      //   来源 = 登记表 索引.json ∪ 场景记忆目录。登记表只提供 owner 面板 id（技能归属靠它），
      //   目录扫描补「新场景不用手工登记就进图」——今天新增的 社交 / 胡闹的大肥鱼 就靠这条。
      //   标签用中文场景名（面板 id 只留在边 id 里），项目归属才能按 项目.json 的 owner（场景名）对上。
      var sceneSeen = {};
      areas.forEach(function (a, i) {
        var id = 'area-' + a.owner;
        var g = GROUP[a.owner] || 'content';
        var memName = String(a.memory || a.name || a.owner).replace(/^场景记忆[\\/]/, '');
        sceneSeen[memName] = 1;
        jobs.push(readText(ROOT + '\\' + String(a.file || '').replace(/\//g, '\\')).then(function (txt) {
          nodes.push({
            id: id, label: a.name || a.owner, title: a.title || '', kind: 'area', group: g,
            path: ROOT + '\\' + String(a.file || '').replace(/\//g, '\\'),
            size: txt.length, region: a.region || '', text: txt,
            owner: a.owner, scene: memName, entryCount: 0,
            memDir: MEM_ROOT + '\\' + memName,
            sceneIndex: MEM_ROOT + '\\' + memName + '\\_索引.json'
          });
          edges.push({ a: 'core', b: id, kind: 'area' });
        }));
      });

      // 自动进图（2026-11-13 修）：场景清单改用 工具\scene-memory.mjs 生成的 `_共享记忆\场景目录.json`。
      //   原来走 oaApi.filesLocal —— 全仓 grep 0 命中（真实壳没有这个 IPC），所以自动扫描**一直静默失效**，
      //   面板只剩手工登记表里的 5 个场景（用户 2026-11-13 报「社交/胡闹的大肥鱼没进来」）。
      //   现在：新场景跑一次 `索引` 就进图，不依赖登记表，也不需要目录扫描能力。
      var SCENE_ONLY = { '其他会话临时项目信息交接文档': 1 };
      var regScenes = (sceneReg && Array.isArray(sceneReg.scenes)) ? sceneReg.scenes : [];
      regScenes.forEach(function (sc, xi) {
        var nm = String((sc && sc.name) || '');
        if (!nm || nm.charAt(0) === '_' || SCENE_ONLY[nm] || sceneSeen[nm]) return;
        var d = MEM_ROOT + '\\' + nm;
        var id = 'area-auto-' + xi;
        var scId = String((sc && sc.id) || '');
        sceneSeen[nm] = 1;
        var an = {
          id: id, label: nm, kind: 'area', group: 'content', r: 10,
          path: d, size: 0, region: '', text: '', auto: true,
          profile: PROFILE_BY_ID[scId] || '',
          owner: '', scene: nm, memDir: d, sceneIndex: d + '\\_索引.json', entryCount: 0,
          sceneId: scId, panels: (sc && sc.panels) || []
        };
        nodes.push(an);
        edges.push({ a: 'core', b: id, kind: 'area' });
        jobs.push(readText(d + '\\场景私有记忆.md').then(function (txt) {
          // §〇 正文（≤1.6 KB）喂给「提及」依赖边：人格 / 生活这类场景才连得到别的场景（2026-11-25）
          if (txt) {
            var sec = String(txt);
            var i0 = sec.indexOf('## §〇');
            if (i0 >= 0) {
              var i1 = sec.indexOf('\n## ', i0 + 4);
              sec = sec.slice(i0, i1 > 0 ? i1 : undefined);
            }
            an.text = sec.slice(0, 1600);
          }
          return statSize(d + '\\场景私有记忆.md');
        }).then(function (sz) {
          if (!sz) return;
          var mid = 'mem-auto-' + xi;
          nodes.push({
            id: mid, label: '§' + nm, kind: 'memory', group: 'memory',
            path: d + '\\场景私有记忆.md', size: sz, isDir: false, ownerPanel: ''
          });
          edges.push({ a: id, b: mid, kind: 'memory' });
        }));
      });

      // 项目节点（2026-10-26）：优先读 dg-dsh 建的登记表 _共享记忆\\项目.json；
      //   没有才退回"列两个真实根目录"。登记表里有 owner/status/aliases ⇒ 归属与状态都比猜的准。
      var fromReg = !!(reg && Array.isArray(reg.projects) && reg.projects.length);
      if (fromReg) {
        reg.projects.forEach(function (pr) {
          if (!pr || !pr.name) return;
          var owner = String(pr.owner || '');
          nodes.push({
            id: 'proj-' + String(pr.id || pr.name),
            label: String(pr.name).slice(0, 24),
            kind: 'project', group: 'project',
            path: (Array.isArray(pr.paths) && pr.paths[0]) || '',
            paths: Array.isArray(pr.paths) ? pr.paths : [],
            owner: owner,
            status: String(pr.status || 'active'),
            aliases: Array.isArray(pr.aliases) ? pr.aliases : [],
            memoryRoot: String(pr.memoryRoot || ''),
            memoryIndex: String(pr.memoryIndex || ''),
            size: 0
          });
        });
        console.log('[neuron] 项目登记表：' + reg.projects.length + ' 个项目');
      }
      var oaApi = (window.app && window.app.oa) || null;   // 列目录能力：项目兜底 + 提交链 都要用
      if (!fromReg && oaApi && oaApi.filesLocal) {
        PROJECT_ROOTS.forEach(function (root) {
          jobs.push(Promise.resolve(oaApi.filesLocal(root)).then(function (r) {
            if (!r || r.ok === false) return;
            (r.rows || []).filter(function (it) {
              return it && it.isDir && NON_PROJECTS.indexOf(String(it.name)) < 0;
            }).slice(0, 40).forEach(function (it) {
              nodes.push({
                id: 'proj-' + root.replace(/[^A-Za-z0-9]/g, '_') + '-' + it.name,
                label: String(it.name).slice(0, 22), kind: 'project', group: 'project',
                path: root + '\\' + it.name, size: it.size || 0, root: root
              });
            });
          }).catch(function () { /* 目录不存在就算了 */ }));
        });
      }

      // 私有记忆节点：优先用 记忆地图.json（一个面板可有多份），没有才退回硬编码表
      areas.forEach(function (a) {
        var list = (memByPanel[a.owner] || (MEMORY_BY_PANEL[a.owner] ? [MEMORY_BY_PANEL[a.owner]] : [])).map(__memAbs);
        list.forEach(function (mp, mi) {
          var isDir = /[\\/]$/.test(mp) || !/\.md$/i.test(mp);
          (isDir ? Promise.resolve(0) : statSize(mp)).then(function (sz) {
            var id = 'mem-' + a.owner + (list.length > 1 ? ('-' + mi) : '');
            nodes.push({
              id: id, label: '§' + a.owner + (list.length > 1 ? ('·' + (mi + 1)) : ''), kind: 'memory', group: 'memory',
              path: mp, size: sz || 0, isDir: isDir, ownerPanel: a.owner
            });
            edges.push({ a: 'area-' + a.owner, b: id, kind: 'memory' });
          });
        });
      });

      // 数据源节点（记忆地图 dataSources）：工具/插件/MCP/会话档案/备份/台账/体检 …
      if (memMap && memMap.dataSources) {
        var SKIP = { scenes: 1, skills: 1, projects: 1, tasks: 1 };   // 这几个已有专门节点
        Object.keys(memMap.dataSources).forEach(function (key) {
          if (SKIP[key]) return;
          var ds = memMap.dataSources[key] || {};
          var nm = ({ tools: '工具', plugins: '插件', mcp: 'MCP', sessions: '会话档案', backups: '备份', docs: '说明台账', health: '体检' })[key] || key;
          var cnt = ds.count;
          nodes.push({
            id: 'src-' + key, label: nm + (cnt ? (' ' + cnt) : ''), kind: 'source', group: 'source',
            path: String(ds.path || ds.board || ''), size: 0, srcKey: key,
            dsInfo: ds
          });
          edges.push({ a: 'core', b: 'src-' + key, kind: 'source' });
        });
      }

      // 提交链（2026-10-26 A 档）：每个面板一条追加式锚点链，只读
      if (oaApi && oaApi.filesLocal) {
        jobs.push(Promise.resolve(oaApi.filesLocal(CHAIN_DIR)).then(function (r) {
          if (!r || r.ok === false) return [];
          var rows = (r.rows || []).filter(function (it) { return it && /\.jsonl$/i.test(it.name); });
          return Promise.all(rows.map(function (it) {
            var panel = String(it.name).replace(/\.jsonl$/i, '');
            return readText(CHAIN_DIR + '\\' + it.name).then(function (txt) {
              var list = String(txt || '').split(/\r?\n/).filter(Boolean).map(function (line) {
                try { return JSON.parse(line); } catch (e) { return null; }
              }).filter(Boolean);
              if (!list.length) return;
              var last = list[list.length - 1];
              nodes.push({
                id: 'chain-' + panel, label: '链 ' + list.length, kind: 'chain', group: 'chain',
                path: CHAIN_DIR + '\\' + panel + '.jsonl', size: 0, panel: panel,
                total: list.length, recent: list.slice(-3).reverse()
              });
              edges.push({ a: 'area-' + panel, b: 'chain-' + panel, kind: 'chain' });
            });
          }));
        }).catch(function () { /* 没有链目录就算了 */ }));
      }

      // 技能归属（2026-10-26）：读 skills\_索引.md 的「属于哪个场景」列，把技能挂到它 owner 的 area 上
      // 2026-10-27 修：那一格写的是「场景名（`场景id` · 面板 `面板id`）」，旧正则取第一个形如 xx-xx 的反引号词
      //   ⇒ pc-cleanup / self-profile / code-dev / oa-ops 被解析成「场景 id」（area-pc-cleanup 之类根本不存在）
      //   ⇒ 边悬空、画不出来 ⇒ 这几个技能点看着"没连线"。现在只认**真实存在的 area owner（面板 id）**。
      var AREA_IDS = {};
      areas.forEach(function (a) { if (a && a.owner) AREA_IDS[a.owner] = 1; });
      var SKILL_OWNER = {};
      jobs.push(readText('<工作台>\\引擎数据\\.dsh\\skills\\_索引.md').then(function (txt) {
        String(txt || '').split(/\r?\n/).forEach(function (line) {
          if (!line.startsWith('| `')) return;
          var cells = line.split('|').map(function (c) { return c.trim(); });
          var name = String(cells[1] || '').replace(/`/g, '');
          var own = String(cells[2] || '');
          var toks = own.match(/`[a-z0-9][a-z0-9-]{1,20}`/g) || [];
          var picked = '';
          for (var ti = 0; ti < toks.length; ti++) {
            var tk = toks[ti].replace(/`/g, '');
            if (AREA_IDS[tk]) { picked = tk; break; }     // 只认真实 area owner
          }
          if (name) SKILL_OWNER[name] = picked;            // 空串 = 没有归属 ⇒ 挂 core
        });
      }).catch(function () { /* 索引读不到就当没归属 */ }));

      // 技能节点（球壳 2）：清单 = 真实目录（2026-10-27 审计①），读不到才用兜底表
      var skillListP = (oaApi && oaApi.filesLocal)
        ? Promise.resolve(oaApi.filesLocal(SKILL_DIR)).then(function (r) {
            if (!r || r.ok === false) return [];
            return (r.rows || []).filter(function (it) {
              return it && it.name && String(it.name).charAt(0) !== '_' && it.isDir !== false;
            }).map(function (it) { return String(it.name); });
          }).catch(function () { return []; })
        : Promise.resolve([]);
      jobs.push(skillListP.then(function (dirs) {
        var list = (dirs && dirs.length) ? dirs.slice().sort() : SKILL_FALLBACK;
        list.forEach(function (n) {
          var id = 'skill-' + n;
          jobs.push(statSize(SKILL_DIR + '\\' + n + '\\SKILL.md').then(function (sz) {
            nodes.push({ id: id, label: n, kind: 'skill', group: 'skill', path: SKILL_DIR + '\\' + n + '\\SKILL.md', size: sz });
            var ownerPanel = SKILL_OWNER[n];
            edges.push({ a: ownerPanel ? ('area-' + ownerPanel) : 'core', b: id, kind: 'skill' });
            if (ownerPanel) ownerSkill[id] = ownerPanel;
          }));
        });
      }));

      return Promise.all(jobs).then(function () { return Promise.all(jobs); }).then(function () {
        // 联想层（2026-11-13 B 层）：读每个场景的 _索引.json → 跨场景联想边 + 新鲜度权重
        return buildAssociations();
      }).then(function () {
        // 项目记忆卫星（2026-11-30）：要等 buildAssociations 读完各项目 memory\_索引.json 才有篇数
        attachProjectMemory();
        projIdxPaths = nodes.filter(function (n) { return n.kind === 'project' && n.memoryIndex; })
          .map(function (n) { return n.memoryIndex; });
      });
    }).then(function () {
      // 路径校验（2026-10-27 审计⑤）：每个节点加载时验一次，失效的标红、详情里写明
      return Promise.all(nodes.filter(function (n) { return n.path; }).map(function (n) {
        return statOk(n.path).then(function (okk) { n.missing = !okk; });
      }));
    }).then(function () {
      // 依赖边：area 文本里提到别的区域 ⇒ 连一条
      // 2026-11-14 修：原来 b 写成「area-」+ 中文区域名（label），而节点 id 是 area-<owner 面板id>
      //   ⇒ 六份区域文件都提到「记忆」，拼出的 area-记忆 根本不存在 ⇒ 12 条边端点全空、全被丢弃
      //   （用户在图上只看到「⛔ 悬空边 12」，既不知道原因也没法处理）。现在先建 label → 真实节点 id 的表。
      var areaIdByLabel = {};
      nodes.filter(function (n) { return n.kind === 'area'; }).forEach(function (n) {
        var k = String(n.label || '');
        if (k && !areaIdByLabel[k]) areaIdByLabel[k] = n.id;   // 同名区域只连第一个，不重复连
      });
      var depSkipped = [];   // 名字提到了、但图上找不到这个区域（留给人看，不悄悄丢）
      var owners = nodes.filter(function (n) { return n.kind === 'area'; }).map(function (n) { return n.label; });
      nodes.filter(function (n) { return n.kind === 'area' && n.text; }).forEach(function (n) {
        owners.forEach(function (o) {
          if (o === n.label) return;
          if (new RegExp('`?' + o.replace(/[-]/g, '\\-') + '`?').test(n.text)) {
            var target = areaIdByLabel[o];
            if (!target) { depSkipped.push({ from: n.id, fromLabel: n.label, toLabel: o }); return; }
            edges.push({ a: n.id, b: target, kind: 'dep' });
          }
        });
      });
      // 重名项目（两组「<机主>的git hub仓库」）：后面缀盘符区分，别让人看混
      var nameCount = {};
      nodes.filter(function (n) { return n.kind === 'project'; }).forEach(function (n) { nameCount[n.label] = (nameCount[n.label] || 0) + 1; });
      nodes.filter(function (n) { return n.kind === 'project' && nameCount[n.label] > 1; }).forEach(function (n) {
        n.label = n.label + '（' + (String(n.root).indexOf('E:') === 0 ? 'E 盘' : 'D 盘') + '）';
      });

      // 项目归属：登记表给了 owner ⇒ 直接连到 owner 的 area；没有才退回"正文里提到名字"的启发式
      var areaById = {};
      nodes.filter(function (n) { return n.kind === 'area'; }).forEach(function (n) { areaById[n.label] = n; });
      var regDone = {};
      nodes.filter(function (n) { return n.kind === 'project' && n.owner; }).forEach(function (n) {
        var target = areaById[n.owner] || null;
        edges.push({ a: target ? target.id : 'core', b: n.id, kind: 'project' });
        regDone[n.id] = 1;
      });

      // 项目归属（兜底）：某 area 正文里出现项目名 ⇒ 连到它；否则挂 core
      var areaNodes = nodes.filter(function (n) { return n.kind === 'area' && n.text; });
      nodes.filter(function (n) { return n.kind === 'project' && !regDone[n.id]; }).forEach(function (p) {
        var owner = null;
        for (var ai = 0; ai < areaNodes.length; ai++) {
          if (String(areaNodes[ai].text).indexOf(p.label) >= 0) { owner = areaNodes[ai]; break; }
        }
        edges.push({ a: owner ? owner.id : 'core', b: p.id, kind: 'project' });
      });
      nodes.forEach(function (n) { delete n.text; n.deg = 0; });
      decoratePersona();                                       // 人格核 + 四瓣（2026-11-25，加在 byId 之前才会被算进边与度）
      var byId = {}; nodes.forEach(function (n) { byId[n.id] = n; });
    // 尺寸变了就重设位图（真机上 ResizeObserver 有时晚一拍）
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    }
      // 2026-10-27：边只留两端都真实存在的；悬空的丢掉并在头部报数（不再"悄悄算一条画不出来的线"）
      // 2026-11-14：不止报数 —— 把丢掉的每条都记下来（起点/终点/类型），点红标能逐条看、能处理
      var nDangling = 0;
      var danglingRows = [];
      for (var ei = edges.length - 1; ei >= 0; ei--) {
        var ee = edges[ei];
        if (byId[ee.a] && byId[ee.b]) continue;
        nDangling++;
        danglingRows.push({ a: ee.a, b: ee.b, kind: ee.kind });
        edges.splice(ei, 1);
      }
      edges.forEach(function (e) { if (byId[e.b]) byId[e.b].deg++; if (byId[e.a]) byId[e.a].deg++; });
      layout();
      layoutPetals();                                          // 「核 + 瓣」的位置在这里定，不被力导向打散
      refitZoom();
      bornAt = performance.now();
      // 2026-10-27 审计③：17 个区域里有「宿主 / 全体场景」两个伪节点，不再叫"场景 17"
      var nArea = nodes.filter(function (n) { return n.kind === 'area'; }).length;
      var nPseudo = nodes.filter(function (n) { return n.kind === 'area' && /^(宿主|全体场景)$/.test(String(n.label)); }).length;
      var nChainN = nodes.filter(function (n) { return n.kind === 'chain'; }).length;
      var nMiss = nodes.filter(function (n) { return n.missing; }).length;
      // 2026-10-27（宿主：这段"看着太丑"）：不再拼一整句纯文本 —— 每项一个小段，整段不拆行；
      //   面板窄时按「·」整段换行（不会把「孤立 0」拆成「孤 / 立 0」），右侧按钮也不会被挤压成两行。
      var nSkillN = nodes.filter(function (n) { return n.kind === 'skill'; }).length;
      var nMemN = nodes.filter(function (n) { return n.kind === 'memory'; }).length;
      var nDocN = nodes.filter(function (n) { return n.kind === 'doc'; }).length;
      var nSrcN = nodes.filter(function (n) { return n.kind === 'source'; }).length;
      var nProjN = nodes.filter(function (n) { return n.kind === 'project'; }).length;
      var nProMemDocs = nodes.filter(function (n) { return n.kind === 'promem'; })
        .reduce(function (s2, n) { return s2 + (n.docCount || 0); }, 0);
      var nAnchorN = nodes.filter(function (n) { return n.kind === 'chain'; }).reduce(function (a, n) { return a + (n.total || 0); }, 0);
      var nLoneN = nodes.filter(function (n) { return n.kind !== 'core' && !n.deg; }).length;
      var chips = [
        { t: '区域 ' + nArea + '（' + (nArea - nPseudo) + ' 场景' + (nPseudo ? ' + 宿主 + 全体' : '') + '）' },
        { t: '技能 ' + nSkillN },
        { t: '私有记忆 ' + nMemN },
        { t: '共享 ' + nDocN },
        { t: '数据源 ' + nSrcN },
        { t: '提交链 ' + nChainN + ' 文件 / ' + nAnchorN + ' 锚点' },
        { t: '项目 ' + nProjN + (nProMemDocs ? (' · 项目记忆 ' + nProMemDocs + ' 篇') : '') },
        { t: '主题 ' + nTopics },
        { t: '联想边 ' + nAssoc },
        { t: '连线 ' + edges.length },
        { t: '孤立 ' + nLoneN, cls: nLoneN ? ' bad' : '', anom: nLoneN ? 'lone' : '' }
      ];
      // 2026-11-14：异常不再是"只报个数字" —— 三块红标都是按钮，点开逐条看原因、当场处理
      if (nDangling) chips.push({ t: '⛔ 悬空边 ' + nDangling, cls: ' bad', anom: 'dangling' });
      chips.push(nMiss ? { t: '⛔ 路径失效 ' + nMiss, cls: ' bad', anom: 'missing' } : { t: '路径全在', cls: ' ok' });
      anomData = {
        dangling: danglingRows,
        depSkip: depSkipped,
        missing: nodes.filter(function (n) { return n.missing; }).map(function (n) { return { label: n.label, path: n.path, kind: n.kind, kindName: EDGE_LABEL[n.kind] || n.kind }; }),
        lone: nodes.filter(function (n) { return n.kind !== 'core' && !n.deg; }).map(function (n) { return { label: n.label, path: n.path, kind: n.kind, kindName: EDGE_LABEL[n.kind] || n.kind }; }),
        areaIdByLabel: areaIdByLabel
      };
      stat.innerHTML = '';
      chips.forEach(function (c, ci) {
        if (ci) stat.appendChild(el('span', 'kneu-sep', '·'));
        if (c.anom) {
          var ab = el('button', 'kneu-seg' + (c.cls || '') + ' kneu-anom-b', c.t);
          ab.type = 'button';
          ab.title = '点开：是哪几条、为什么、怎么处理';
          ab.addEventListener('click', function (ev) { ev.stopPropagation(); anomOpen(c.anom); });
          stat.appendChild(ab);
        } else {
          stat.appendChild(el('span', 'kneu-seg' + (c.cls || ''), c.t));
        }
      });
      stat.title = '数据源：引擎\\场景记忆\\_共享记忆（索引/项目/记忆地图/提交链）+ 各项目 memory\\_索引.json（项目记忆卫星/下钻）+ .dsh\\skills 目录'
        + ' · 核对时间 ' + new Date().toLocaleString('zh-CN', { hour12: false });
    }).catch(function (e) {
      stat.textContent = '读不到共享记忆：' + ((e && e.message) || e);
    });
  }

  // ---------- 3D 布置：力导向（2026-11-13 重做） ----------
  //   旧版是「内核居中 → 场景一圈 → 技能一圈 → 卫星外挂」的同心摆位，看着就是一棵树；
  //   现在改成 3D 受力布局：全局斥力把点摊开、连线当弹簧把相关节点拉成簇、最后再硬推一遍碰撞分离。
  //   · 种子固定（黄金角球面）⇒ 每次重读形态一致，不会"随机跳"
  //   · 布置完按包围球算 fitZoom 铺满面板；节点多时形态仍是网，不是同心环
  function layout() {
    var n = nodes.length;
    if (!n) return;
    var R_KIND = { core: 13, area: 10, project: 6.6, topic: 6.8, memory: 5.2, promem: 5.6, skill: 4.8, source: 4.8, chain: 4.2, doc: 7, shareddoc: 6.4, petal: 7.5 };
    var TIER = { core: 0, doc: 120, source: 170, area: 285, topic: 330, project: 350, memory: 380, promem: 395, skill: 445, chain: 475, shareddoc: 320, memcat: 150, memdoc: 285, drillproj: 0, petal: 90 };
    var W_KIND = { area: 0.24, source: 0.30, skill: 0.55, project: 0.80, memory: 0.85, promem: 1.0, dep: 1.0, chain: 0.45, doc: 0.40, assoc: 0.90, petal: 0.95 };
    // 1. 半径：场景按正文体量；项目记忆按篇数；其余按节点类型
    nodes.forEach(function (x) {
      if (x.kind === 'area') x.r = 9 + Math.min(6, Math.sqrt((x.size || 0) / 900));
      else if (x.kind === 'promem') x.r = 5.2 + Math.min(3.2, Math.sqrt(x.docCount || 0) / 2.2);
      else x.r = R_KIND[x.kind] || 5;
    });
    // 2. 初值：黄金角球面（确定性），层级只给初始半径，最终形态交给力
    var GA = Math.PI * (3 - Math.sqrt(5));
    nodes.forEach(function (x, i) {
      if (x.kind === 'core' || x.kind === 'drillproj') { x.x = 0; x.y = 0; x.z = 0; return; }
      var rr = (TIER[x.kind] != null ? TIER[x.kind] : 285) || 1;
      var yy = 1 - (2 * (i + 0.5)) / n;
      var rad = Math.sqrt(Math.max(0, 1 - yy * yy));
      var t = i * GA;
      x.x = Math.cos(t) * rad * rr;
      x.y = yy * rr * 0.82;
      x.z = Math.sin(t) * rad * rr;
    });
    // 3. 弹簧：只认真实存在的边；core 那头当"背景骨"，权重压低，别把图拉成星形
    var byId = {}, idxById = {};
    nodes.forEach(function (x, i) { byId[x.id] = x; idxById[x.id] = i; });
    var springs = edges.filter(function (e) { return byId[e.a] && byId[e.b]; }).map(function (e) {
      return {
        ia: idxById[e.a], ib: idxById[e.b], w: W_KIND[e.kind] || 0.5,
        rest: (e.a === 'core' || e.b === 'core') ? 300 : 96
      };
    });
    // 4. 受力迭代：斥力 + 弹簧 + 向心，FR 式退火（温度往下走，不会抖）
    var ITER = 260, K2 = 118 * 118;
    var fX = new Array(n), fY = new Array(n), fZ = new Array(n);
    var it, i, j;
    for (it = 0; it < ITER; it++) {
      var temp = 240 * (1 - it / ITER) + 8;
      for (i = 0; i < n; i++) { fX[i] = 0; fY[i] = 0; fZ[i] = 0; }
      // 斥力：两两推开；比"最小间距"还近的额外加一档
      for (i = 0; i < n; i++) {
        var a = nodes[i];
        for (j = i + 1; j < n; j++) {
          var b = nodes[j];
          var dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
          var d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < 1) { d2 = 1; dx += 0.01 * (j - i); dy -= 0.01 * (j - i); }
          var d = Math.sqrt(d2), ux = dx / d, uy = dy / d, uz = dz / d;
          var minD = a.r + b.r + 24;
          var f = Math.min(620, K2 / d2);
          if (d < minD) f += (minD - d) * 8;
          fX[i] += ux * f; fY[i] += uy * f; fZ[i] += uz * f;
          fX[j] -= ux * f; fY[j] -= uy * f; fZ[j] -= uz * f;
        }
      }
      // 弹簧：把有关系的节点拉成簇
      for (var si = 0; si < springs.length; si++) {
        var sp = springs[si], na = nodes[sp.ia], nb = nodes[sp.ib];
        var sdx = nb.x - na.x, sdy = nb.y - na.y, sdz = nb.z - na.z;
        var sd = Math.sqrt(sdx * sdx + sdy * sdy + sdz * sdz) || 1;
        var sf = (sd - sp.rest) * 0.055 * sp.w;
        var sx = sdx / sd * sf, sy = sdy / sd * sf, sz = sdz / sd * sf;
        fX[sp.ia] += sx; fY[sp.ia] += sy; fZ[sp.ia] += sz;
        fX[sp.ib] -= sx; fY[sp.ib] -= sy; fZ[sp.ib] -= sz;
      }
      // 向心 + 位移（单步不超过当前温度）
      for (i = 0; i < n; i++) {
        var p = nodes[i];
        var gx = fX[i] - p.x * 0.012, gy = fY[i] - p.y * 0.010, gz = fZ[i] - p.z * 0.012;
        var mag = Math.sqrt(gx * gx + gy * gy + gz * gz);
        if (!mag || !isFinite(mag)) continue;
        var step = Math.min(mag, temp);
        p.x += gx / mag * step; p.y += gy / mag * step; p.z += gz / mag * step;
      }
    }
    // 5. 碰撞分离：力跑完再硬推一遍，保证任何角度都不叠点
    for (var pass = 0; pass < 22; pass++) {
      for (var p1 = 0; p1 < n; p1++) {
        for (var p2 = p1 + 1; p2 < n; p2++) {
          var A = nodes[p1], B = nodes[p2];
          var ddx = B.x - A.x, ddy = B.y - A.y, ddz = B.z - A.z;
          var dd = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz) || 1;
          var need = (A.r + B.r) * 1.9 + 14;
          if (dd >= need) continue;
          var push = (need - dd) * 0.5;
          A.x -= ddx / dd * push; A.y -= ddy / dd * push; A.z -= ddz / dd * push;
          B.x += ddx / dd * push; B.y += ddy / dd * push; B.z += ddz / dd * push;
        }
      }
    }
    // 6. 归一 + 定焦距：缩到包围球能铺满面板（z 略压扁，远处的点别缩成点）
    var extXZ = 1, extY = 1;
    nodes.forEach(function (x) {
      if (x.kind === 'core') return;
      extXZ = Math.max(extXZ, Math.hypot(x.x, x.z));
      extY = Math.max(extY, Math.abs(x.y));
    });
    // 横向多给一点（面板多半比高宽），竖向收一点：图才铺得满而不是挤在中轴
    var k = Math.min(520 / extXZ, 300 / extY);
    nodes.forEach(function (x) { x.x *= k * 1.45; x.y *= k * 0.92; x.z *= k * 1.35; });
    // 7. 屏幕空间再分一次：投影到当前视角后，把看得见的重叠硬推开（只动 x/y，不动 z）
    for (var sr = 0; sr < 12; sr++) {
      var anyOver = false;
      var pj = nodes.map(function (x) { return projectAt(x, 1); });
      for (var u = 0; u < n; u++) {
        for (var v = u + 1; v < n; v++) {
          var du = pj[v].x - pj[u].x, dv = pj[v].y - pj[u].y;
          var dist = Math.hypot(du, dv) || 1;
          var needP = (nodes[u].r + nodes[v].r) * pj[u].s * 2.1 + 4;
          if (dist >= needP) continue;
          anyOver = true;
          var psh = (needP - dist) * 0.5;
          var nx2 = du / dist, ny2 = dv / dist;
          nodes[u].x -= nx2 * psh / Math.max(0.2, pj[u].s);
          nodes[u].y -= ny2 * psh / Math.max(0.2, pj[u].s);
          nodes[v].x += nx2 * psh / Math.max(0.2, pj[v].s);
          nodes[v].y += ny2 * psh / Math.max(0.2, pj[v].s);
        }
      }
      if (!anyOver) break;
    }
    refitZoom();
  }

  // 焦距：按当前节点位置算包围球，让图铺满面板（重读 / 复位 / 改窗口大小都走这里）
  function refitZoom() {
    if (!nodes.length) return;
    var mx = 1, my = 1;
    nodes.forEach(function (x) {
      var pp = projectAt(x, 1);
      mx = Math.max(mx, Math.abs(pp.x - W / 2));
      my = Math.max(my, Math.abs(pp.y - H / 2));
    });
    fitZoom = Math.max(0.45, Math.min(2.4, Math.min((W * 0.46) / mx, (H * 0.42) / my)));
    zoom = fitZoom;
  }
  // ---------- 画布 ----------
  function fit() {
    dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
    var rect = body.getBoundingClientRect();
    // 2026-10-26 真机排查：面板刚建时 rect 可能是 0 ⇒ 先看 clientWidth/Height，还是 0 就下一帧再量
    var cw = body.clientWidth || 0, ch = body.clientHeight || 0;
    var w0 = Math.round(rect.width) || cw, h0 = Math.round(rect.height) || ch;
    if (!w0 || !h0) {
      if (!fit._tries) fit._tries = 0;
      if (fit._tries++ < 60 && !disposed) requestAnimationFrame(fit);
      w0 = w0 || W || 320; h0 = h0 || H || 240;
    } else fit._tries = 0;
    W = Math.max(320, w0);
    H = Math.max(240, h0);
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    cv.style.width = W + 'px'; cv.style.height = H + 'px';
    makeStars();
    if (nodes.length) refitZoom();   // 窗口尺寸变了就重新铺满（节点位置不动）
  }
  // 投影：projectAt 吃外部焦距；project 用当前 zoom（布置时要按 zoom=1 量包围球）
  function projectAt(n, zz) {
    var cy = Math.cos(ry), sy = Math.sin(ry);
    var x1 = n.x * cy - n.z * sy;
    var z1 = n.x * sy + n.z * cy;
    var cx0 = Math.cos(rx), sx0 = Math.sin(rx);
    var y1 = n.y * cx0 - z1 * sx0;
    var z2 = n.y * sx0 + z1 * cx0;
    var f = 820;
    var s = (f / (f + z2 + 420)) * zz;
    return { x: W / 2 + x1 * s, y: H / 2 + y1 * s, s: s, z: z2 };
  }
  function project(n) { return projectAt(n, zoom); }
  function draw() {
    var ctx = cv.getContext('2d');
    try { drawInner(ctx); } catch (e) {
      try {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, W, H);
        ctx.font = '700 15px Consolas, monospace';
        ctx.fillStyle = '#ff4d6d';
        ctx.textAlign = 'left';
        ctx.fillText('neuron 绘制出错：' + ((e && e.message) || e), 16, 60);
      } catch (e2) { wbWarn(e2) }
    }
  }
  function drawInner(ctx) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    var C = kpal();
    // 背景：深色主题是「中心微光 + 暗角」的星空；浅色主题画在纸面上 —— 底色交给 .kneu-wrap
    // 的 CSS 渐变（白 → #fafafa），画布保持透明，不铺深色、也不压暗角。
    if (!C.paper) {
      var bg = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, Math.max(W, H) * 0.62);
      bg.addColorStop(0, 'rgba(30,54,96,.55)');
      bg.addColorStop(1, 'rgba(6,9,16,0)');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);
    }
    var tt = fx ? (performance.now() / 1000) : 0;
    // 星点（有动效时轻微明暗呼吸，静止时一片星空）；浅色主题退成"纸面尘埃"，只留一点纹理
    if (stars.length) {
      for (var si = 0; si < stars.length; si++) {
        var st = stars[si];
        var tw = fx ? (0.35 + 0.65 * (0.5 + 0.5 * Math.sin(tt * st.sp + st.ph))) : 0.55;
        ctx.beginPath();
        ctx.arc(st.x, st.y, C.paper ? st.r * 0.85 : st.r, 0, 6.2832);
        ctx.fillStyle = 'rgba(' + C.starRGB + ',' + (C.starK * tw) + ')';
        ctx.fill();
      }
    }
    // 暗角：把注意力收到中间（纸面不压暗角，否则四边像脏了）
    if (!C.paper) {
      var vg = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.32, W / 2, H / 2, Math.max(W, H) * 0.78);
      vg.addColorStop(0, 'rgba(0,0,0,0)');
      vg.addColorStop(1, 'rgba(2,4,9,.55)');
      ctx.fillStyle = vg;
      ctx.fillRect(0, 0, W, H);
    }

    // ══ 入场动画（2026-10-27 科幻版）══
    //   节拍：核心点火(0~0.3s) → 冲击波+扫描线(0.15~1.1s) → 连线逐条生长(0.26~1.9s) → 节点被依次点亮(0.26~1.8s) → 余晖淡出
    //   全程一次（2.4s），只在 fx 开着时跑；跑完所有进度=1，完全退回原来的静态渲染路径。
    var INTRO = 2400;
    var animOn = fx || introBoot;                                          // 动效关也允许"重读"重播一次
    var ei = animOn ? Math.max(0, performance.now() - (bornAt || 0)) : INTRO; // 已进入的毫秒数
    if (introBoot && ei > INTRO + 400) introBoot = false;                   // 只播一次，播完自动熄
    var eo = 1 - Math.pow(1 - Math.min(1, ei / INTRO), 3);                  // easeOutCubic：先快后慢
    var introOn = animOn && ei < INTRO + 400;
    var kk = 0.86 + 0.14 * eo;                                              // 位置只从 86% 展开，主要靠"生长"而不是"炸开"
    var D2C = Math.hypot(W, H) * 0.5 || 1;                                  // 画面中心 → 角的距离
    function waveT(norm) { return 260 + norm * 1150; }                      // 冲击波到达某处的时间
    function nodeNorm(n) {
      var qq = project(n);
      return Math.min(1, Math.hypot(qq.x - W / 2, qq.y - H / 2) / D2C);
    }
    function P(n) {
      var pp = project(n);
      if (kk < 0.999) { pp.x = W / 2 + (pp.x - W / 2) * kk; pp.y = H / 2 + (pp.y - H / 2) * kk; }
      return pp;
    }

    var byId = {}; nodes.forEach(function (n) { byId[n.id] = n; });
    var selN = sel ? byId[sel] : null;
    var hoverN = hover ? byId[hover] : null;
    var neigh = {};
    if (hoverN) {
      neigh[hoverN.id] = true;
      edges.forEach(function (e) {
        if (e.a === hoverN.id) neigh[e.b] = true;
        if (e.b === hoverN.id) neigh[e.a] = true;
      });
    }
    function dimmed(n) {
      if (q) {
        // 搜索不只比节点标签：摘要 / 人物 / 通道 / 全文标题也能命中（截断后的标签搜不到原词）
        var hay = (n.id + ' ' + (n.label || '') + ' ' + (n.title || '') + ' ' + (n.full || '') + ' '
          + (n.summary || '') + ' ' + (n.person || '') + ' ' + (n.channel || '') + ' '
          + (n.region || '') + ' ' + (n.path || '')).toLowerCase();
        if (hay.indexOf(q) < 0 && n.kind !== 'core') return true;
      }
      if (hoverN) return !neigh[n.id];
      return false;
    }
    // 只看记忆：留下的种类（内核/场景/私有记忆/提交链/共享文档）
    var MEM_KINDS = { core: 1, area: 1, memory: 1, promem: 1, project: 1, chain: 1, doc: 1, shareddoc: 1, topic: 1 };
    function keep(n) { return DRILL_STATE.drill ? true : (!onlyMem || !!MEM_KINDS[n.kind]); }
    function col(group) { return kcolor(group); }
    function safeR(n, ps) { var r = n.r * ps; return (isFinite(r) && r > 0) ? Math.max(1.6, r) : 1.6; }

    // 先画线（远的先画）
    var segs = edges.map(function (e) {
      var a = byId[e.a], b = byId[e.b];
      if (!a || !b) return null;
      if (!keep(a) || !keep(b)) return null;
      var pa = P(a), pb = P(b);
      return { e: e, a: a, b: b, pa: pa, pb: pb, z: (pa.z + pb.z) / 2 };
    }).filter(Boolean).sort(function (x, y) { return y.z - x.z; });
    segs.forEach(function (s) {
      var hot = hoverN && (s.e.a === hoverN.id || s.e.b === hoverN.id);
      var active = selN && (s.e.a === selN.id || s.e.b === selN.id);
      // 入场：这条线什么时候开始长（按边中点离中心远近，像冲击波扫过去），长 520ms，从 a 端推向 b 端
      var gp = 1;
      if (introOn) {
        var mx = (s.pa.x + s.pb.x) / 2 - W / 2, my = (s.pa.y + s.pb.y) / 2 - H / 2;
        var mn = Math.min(1, Math.hypot(mx, my) / D2C);
        var gt = (ei - waveT(mn)) / 520;
        gp = gt <= 0 ? 0 : (gt >= 1 ? 1 : 1 - Math.pow(1 - gt, 3));
        if (gp <= 0) return;                       // 还没轮到这个方向
      }
      var alpha = (hot ? 0.55 : (active ? 0.4 : Math.max(0.05, C.edgeBaseA - s.z / 2600))) * (fx ? (0.5 + 0.5 * eo) : 1);
      if (introOn) alpha *= 0.35 + 0.65 * gp;
      if (s.e.kind === 'skill') alpha *= 0.55;
      if (dimmed(s.a) && dimmed(s.b)) alpha *= 0.25;
      // 线的颜色按类型分（记忆=近白/石板、项目=青、依赖=青蓝、联想=青绿、其余=蓝），一眼能分出关系
      var lc = (s.e.kind === 'memory' || s.e.kind === 'promem') ? C.edge.memory
        : (s.e.kind === 'project') ? C.edge.project
        : (s.e.kind === 'assoc') ? C.edge.project
        : (s.e.kind === 'dep') ? C.edge.dep : C.edge.other;
      var core = hot ? 1.7 : (s.e.kind === 'dep' ? 1.15 : 0.9);
      if (s.e.kind === 'assoc') {                 // 联想边按相似分加粗：越像越粗，但不抢骨线
        core = 0.7 + 1.0 * (s.e.w || 1);
        alpha *= Math.min(1, 0.45 + (s.e.w || 1) / 4);
      }
      var backbone = (s.e.kind === 'area' || s.e.kind === 'source');
      if (backbone) { core = 0.8; alpha *= 0.5; }
      var ex2 = s.pb.x, ey2 = s.pb.y;
      if (gp < 1) { ex2 = s.pa.x + (s.pb.x - s.pa.x) * gp; ey2 = s.pa.y + (s.pb.y - s.pa.y) * gp; }
      // 曲线：中点沿法线偏一点 ⇒ 像突触而不是树杈；偏向由两端 id 定，形态稳定
      var ddx = ex2 - s.pa.x, ddy = ey2 - s.pa.y;
      var len = Math.hypot(ddx, ddy) || 1;
      var bend = Math.min(40, len * 0.18) * (((s.e.a.length + s.e.b.length) % 2) ? 1 : -1);
      var cx4 = (s.pa.x + ex2) / 2 - (ddy / len) * bend;
      var cy4 = (s.pa.y + ey2) / 2 + (ddx / len) * bend;
      ctx.beginPath();
      ctx.moveTo(s.pa.x, s.pa.y);
      ctx.quadraticCurveTo(cx4, cy4, ex2, ey2);
      if (fx && (hot || active)) {              // 悬停/选中：跑虚线流光
        ctx.setLineDash([5, 6]);
        ctx.lineDashOffset = -(tt * 26) % 11;
      } else if (backbone) {
        ctx.setLineDash([3, 8]);                // 骨线走虚线：不再像"从中心发散的一棵树"
      }
      if (fx && !backbone) {                    // 霓虹光晕（宽、淡）；浅色下只是极柔的一层
        ctx.strokeStyle = 'rgba(' + lc + ',' + (alpha * C.edgeGlowK) + ')';
        ctx.lineWidth = core * 2.8;
        ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(' + lc + ',' + alpha + ')';
      ctx.lineWidth = core;
      ctx.stroke();
      ctx.setLineDash([]);      if (introOn && gp < 1) {                     // 生长头：亮点把线"推"出来
        ctx.beginPath();
        ctx.arc(ex2, ey2, 2.4 + 1.8 * (1 - gp), 0, 6.2832);
        ctx.fillStyle = 'rgba(' + C.growA + ',' + (0.55 + 0.4 * (1 - gp)) + ')';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(ex2, ey2, 7 + 9 * (1 - gp), 0, 6.2832);
        ctx.fillStyle = 'rgba(' + C.growB + ',' + (0.22 * (1 - gp)) + ')';
        ctx.fill();
      }
    });

    // 扫描光（高级感的关键：一次只有一条边在走，不抢戏）
    if (fx && segs.length && kk > 0.9) {
      var CYC = 2.4;
      var slot = Math.floor(tt / CYC);
      var sg2 = segs[slot % segs.length];
      if (sg2 && !dimmed(sg2.a) && !dimmed(sg2.b)) {
        var run2 = (tt % CYC) / CYC;
        var fade = Math.sin(Math.PI * run2);
        var ddx = sg2.pb.x - sg2.pa.x, ddy = sg2.pb.y - sg2.pa.y;
        var hx2 = sg2.pa.x + ddx * run2, hy2 = sg2.pa.y + ddy * run2;
        for (var t2 = 0; t2 < 6; t2++) {
          var q2 = Math.max(0, run2 - t2 * 0.022);
          var x2 = sg2.pa.x + ddx * q2, y2 = sg2.pa.y + ddy * q2;
          ctx.beginPath();
          ctx.arc(x2, y2, 1.5 - t2 * 0.16, 0, 6.2832);
          ctx.fillStyle = 'rgba(' + C.scanA + ',' + (0.5 * fade * (1 - t2 / 6)) + ')';
          ctx.fill();
        }
        ctx.beginPath();
        ctx.arc(hx2, hy2, 2.2, 0, 6.2832);
        ctx.fillStyle = 'rgba(' + C.scanB + ',' + (0.85 * fade) + ')';
        ctx.fill();
      }
    }

    // 入场专属特效（只在前 2.8 秒，跑完这段画面回到原来的样子）
    if (introOn) {
      var cx0 = W / 2, cy0 = H / 2;
      var maxR = Math.hypot(W, H) * 0.62;
      // ① 核心点火闪光（前 320ms）
      if (ei < 320) {
        var fl = 1 - ei / 320;
        var fg = ctx.createRadialGradient(cx0, cy0, 0, cx0, cy0, 90 + 130 * fl);
        fg.addColorStop(0, 'rgba(' + C.flashA + ',' + (0.45 * fl * C.flashK) + ')');
        fg.addColorStop(0.4, 'rgba(' + C.flashB + ',' + (0.2 * fl * C.flashK) + ')');
        fg.addColorStop(1, 'rgba(' + C.flashC + ',0)');
        ctx.fillStyle = fg;
        ctx.fillRect(0, 0, W, H);
      }
      // ② 两层冲击波（错开 180ms，从核心向外扩散、变淡变细）
      for (var wi = 0; wi < 2; wi++) {
        var wt = (ei - wi * 180) / 1100;
        if (wt > 0 && wt < 1) {
          var wr = maxR * (1 - Math.pow(1 - wt, 2.2));
          ctx.beginPath();
          ctx.arc(cx0, cy0, wr, 0, 6.2832);
          ctx.lineWidth = 2.4 - 1.4 * wt;
          ctx.strokeStyle = 'rgba(' + C.waveA + ',' + (C.waveK * (1 - wt) * (1 - wt)) + ')';
          ctx.stroke();
        }
      }
      // ③ 扫描线：一次从上往下抹过（0.15~1.0s），像雷达扫过整片星图
      var sc = (ei - 150) / 850;
      if (sc > 0 && sc < 1) {
        var sy = H * (sc * sc * (3 - 2 * sc));
        var lg = ctx.createLinearGradient(0, sy - 90, 0, sy);
        lg.addColorStop(0, C.sweep0);
        lg.addColorStop(0.85, C.sweep1);
        lg.addColorStop(1, C.sweep2);
        ctx.fillStyle = lg;
        ctx.fillRect(0, sy - 90, W, 90);
        ctx.beginPath();
        ctx.moveTo(0, sy); ctx.lineTo(W, sy);
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(' + C.sweepLine + ',' + (C.sweepLineK * Math.sin(Math.PI * sc)) + ')';
        ctx.stroke();
      }
      // ④ 沿线奔跑的粒子：入场时 5 颗，错开时间，跑完就没了
      if (segs.length) {
        for (var pi2 = 0; pi2 < 5; pi2++) {
          var pr2 = ((ei / 900) + pi2 * 0.21) % 1;
          if (pr2 <= 0 || pr2 >= 1) continue;
          var s3 = segs[(pi2 * 7 + Math.floor(ei / 900)) % segs.length];
          if (!s3) continue;
          var hx3 = s3.pa.x + (s3.pb.x - s3.pa.x) * pr2;
          var hy3 = s3.pa.y + (s3.pb.y - s3.pa.y) * pr2;
          ctx.beginPath();
          ctx.arc(hx3, hy3, 1.8, 0, 6.2832);
          ctx.fillStyle = 'rgba(' + C.partA + ',' + (0.55 * Math.sin(Math.PI * pr2)) + ')';
          ctx.fill();
        }
      }
    }

    // 再画节点（按深度排序）；标签只收集不画，等所有节点画完再统一避让、落笔
    var labelItems = [];
    var list = nodes.filter(keep).map(function (n) { return { n: n, p: project(n) }; }).sort(function (a, b) { return a.p.z - b.p.z; });
    list.forEach(function (it) {
      var n = it.n, p = it.p;
      // 入场：节点等冲击波到达才亮（离中心越远越晚），亮的那一下带一圈扩散光环
      var np2 = 1, nring = 0;
      if (introOn) {
        var nt = (ei - waveT(nodeNorm(n))) / 420;
        np2 = nt <= 0 ? 0 : (nt >= 1 ? 1 : 1 - Math.pow(1 - nt, 3));
        if (np2 <= 0) return;
        nring = np2 < 1 ? (1 - np2) : 0;
      }
      var r = safeR(n, p.s) * (fx ? (0.55 + 0.45 * kk) : 1) * (introOn ? (0.5 + 0.5 * np2) : 1);
      var alpha = dimmed(n) ? 0.18 : Math.max(0.35, 1 - p.z / 1500);
      if (n.heat != null) alpha *= 0.45 + 0.55 * n.heat;      // 新鲜度：新记忆亮、旧记忆暗（2026-11-13）
      if (introOn) alpha *= 0.25 + 0.75 * np2;
      var c = col(n.group);
      var empty = n.kind === 'area' && n.empty;      // 空场景：淡填 + 虚线圈，不伪装成"有记忆"
      if (n.kind === 'project') { if (n.status === 'delivery') c = C.delivery; else if (n.status === 'archived' || n.status === 'parked') c = C.archived; }
      // 外晕：只负责"发光"，不做球面高光 —— 旧版的糖果球在浅色主题下像脏点
      var g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r * C.glowR);
      g.addColorStop(0, hexA(c, C.glowK1 * alpha * (empty ? 0.3 : 1)));
      g.addColorStop(0.45, hexA(c, C.glowK2 * alpha * (empty ? 0.3 : 1)));
      g.addColorStop(1, hexA(c, 0));
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(p.x, p.y, r * C.glowR, 0, Math.PI * 2); ctx.fill();
      // 胞体：实心圆 + 一圈细膜 + 中心核点；远看也是"节点"而不是"糊块"
      ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fillStyle = hexA(c, (empty ? 0.18 : 0.94) * alpha);
      ctx.fill();
      if (empty) {
        ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.setLineDash([3, 4]);
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = hexA(c, 0.55 * alpha);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.beginPath(); ctx.arc(p.x, p.y, Math.max(0.6, r - 0.85), 0, Math.PI * 2);
      ctx.lineWidth = 0.9;
      ctx.strokeStyle = hexA('#ffffff', C.nodeEdgeA * alpha);
      ctx.stroke();
      ctx.beginPath(); ctx.arc(p.x - r * 0.24, p.y - r * 0.26, Math.max(0.8, r * 0.24), 0, 6.2832);
      ctx.fillStyle = hexA('#ffffff', 0.5 * alpha);
      ctx.fill();
      // 场景节点：外一圈缓慢自转的虚线轨道（神经元的"树突环"，也是场景唯一的身份标记）
      if (n.kind === 'area') {
        ctx.save();
        ctx.translate(p.x, p.y);
        if (fx) ctx.rotate(tt * 0.10 + (n.id.length % 5) * 0.5);
        ctx.beginPath();
        ctx.setLineDash([2, 6]);
        ctx.arc(0, 0, r + 9, 0, 6.2832);
        ctx.lineWidth = 1;
        ctx.strokeStyle = hexA(c, 0.40 * alpha);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }
      if (nring > 0) {                             // 点亮瞬间：一圈光环扩散出去
        ctx.beginPath();
        ctx.arc(p.x, p.y, r + 4 + 26 * (1 - nring), 0, 6.2832);
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = hexA(C.ringNew, 0.55 * nring);
        ctx.stroke();
      }
      if (n.missing) {                     // 2026-10-27 审计⑤：路径失效的点 → 红虚线圈
        ctx.beginPath();
        ctx.arc(p.x, p.y, r + 3.5, 0, 6.2832);
        ctx.setLineDash([2, 3]);
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = 'rgba(229,72,77,.8)';
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (n.kind === 'core') {             // 核心外圈：必须显式重开路径，否则描的是上一笔（核点小圆）
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, 6.2832);
        ctx.lineWidth = 2; ctx.strokeStyle = hexA(C.ringCore, 0.8); ctx.stroke();
      }
      if (n.kind === 'core' && fx) {       // 核心：缓慢旋转的细光环（全图唯一的常驻动效）
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(tt * 0.25);
        ctx.beginPath();
        ctx.setLineDash([3, 8]);
        ctx.arc(0, 0, r + 7, 0, 6.2832);
        ctx.lineWidth = 1.1;
        ctx.strokeStyle = hexA(C.ringRot, 0.5);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }
      if (selN && n.id === selN.id) {     // 选中：外圈光环
        ctx.beginPath();
        ctx.arc(p.x, p.y, r + 5, 0, 6.2832);
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = hexA(C.ringSel, 0.75);
        ctx.stroke();
      }
      // 标签候选：悬停 / 选中 / 搜索命中永远要，其余按模式给
      var show = false;
      if (labelMode === 2) show = n.kind === 'core' || (hoverN && n.id === hoverN.id) || (selN && n.id === selN.id);
      else if (labelMode === 1) show = true;
      else show = n.kind === 'core' || (hoverN && n.id === hoverN.id) || (selN && n.id === selN.id)
        || (q && !dimmed(n)) || (n.kind === 'area' && p.s > 0.55)
        || (n.kind === 'project' && (n.id === sel || n.id === hover || (p.s > 1.05 && n.deg > 0)))
        || (n.kind === 'promem' && (n.id === sel || n.id === hover || p.s > 0.62));
      if (show) {
        labelItems.push({
          node: n, p: p, r: r, dim: dimmed(n),
          force: !!(hoverN && n.id === hoverN.id) || !!(selN && n.id === selN.id) || !!(q && !dimmed(n))
        });
      }
    });
    drawLabels(labelItems, list);
  }

  // ---------- 标签：第二遍统一摆位（先场景、后卫星；撞满就让位，悬停/选中的最后画在最上层） ----------
  function drawLabels(items, list) {
    if (!items.length) return;
    var ctx = cv.getContext('2d');
    var C = kpal();
    var PRI = { core: 0, drillproj: 0, area: 1, petal: 1.4, project: 2, topic: 2.5, promem: 3.2, memory: 3, chain: 4, shareddoc: 5, memcat: 5, skill: 6, source: 7, doc: 8, memdoc: 9 };
    // 已占位方框：节点胞体全算（标签不许压住别的节点），HUD 那条也留出来
    var boxes = [{ x1: -1, x2: W, y1: -1, y2: 44 }];
    list.forEach(function (it) {
      if (it.p.s <= 0.42) return;
      boxes.push({ id: it.n.id, x1: it.p.x - it.r - 2, x2: it.p.x + it.r + 2, y1: it.p.y - it.r - 2, y2: it.p.y + it.r + 2 });
    });
    function clash(box, selfId) {
      for (var bi = 0; bi < boxes.length; bi++) {
        var b = boxes[bi];
        if (b.id && b.id === selfId) continue;
        if (box.x1 < b.x2 && box.x2 > b.x1 && box.y1 < b.y2 && box.y2 > b.y1) return true;
      }
      return false;
    }
    items.sort(function (a, b) {
      if (a.force !== b.force) return a.force ? 1 : -1;              // 悬停/选中最后画，永远在最上层
      return (PRI[a.node.kind] || 9) - (PRI[b.node.kind] || 9);
    });
    // 一次性诊断：标签到底用了什么色 / 什么字（排障时看 server.log 的 neuron 行）
    if (!window.__wbNeuronDbg) {
      window.__wbNeuronDbg = 1;
      try {
        var s0 = items[0];
        wbWarn('标签色 fg=' + C.labelFg + ' force=' + C.labelFgForce + ' bg=' + C.labelBg + '@' + C.labelBgA
          + ' dim=' + C.labelDim + ' line=' + C.labelLine + ' lbl=' + String((s0 && s0.node && s0.node.label) || ''), 'neuron');
      } catch (e0) { /* 可静默：诊断失败不影响绘制 */ }
    }
    items.forEach(function (it) {
      var n = it.node, p = it.p, r = it.r;
      // 字号（2026-12-03 用户：字看不清）：普通节点 9 → 11，项目 10 → 12，区域 11 → 13，内芯 13 → 15
      var fsz = n.kind === 'core' ? 15 : (n.kind === 'area' ? 13 : (n.kind === 'project' ? 12 : 11));
      ctx.font = (n.kind === 'core' ? '700 15px' : (n.kind === 'area' ? '600 13px' : '500 ' + fsz + 'px')) + ' ui-sans-serif, "Microsoft YaHei", system-ui';
      var lbl = String(n.label || '');
      // 悬停 / 选中时画全称（条目卡片只放「日期 + 关键词」，全标题要能看到；2026-11-25）
      if (it.force && (n.full || n.title)) lbl = String(n.full || n.title);
      if (lbl.length > 48) lbl = lbl.slice(0, 46) + '…';
      if (n.kind === 'skill' && lbl.length > 15) lbl = lbl.slice(0, 14) + '…';
      var tw = ctx.measureText(lbl).width;
      var d = r + 8;
      // 八向候选：上 / 下 / 右 / 左 / 四角，挑第一个不撞的
      var cands = [
        { lx: p.x, ly: p.y - d, align: 'center' },
        { lx: p.x, ly: p.y + d + 5, align: 'center' },
        { lx: p.x + d, ly: p.y + 4, align: 'left' },
        { lx: p.x - d, ly: p.y + 4, align: 'right' },
        { lx: p.x + d * 0.72, ly: p.y - d * 0.72, align: 'left' },
        { lx: p.x - d * 0.72, ly: p.y - d * 0.72, align: 'right' },
        { lx: p.x + d * 0.72, ly: p.y + d * 0.72 + 5, align: 'left' },
        { lx: p.x - d * 0.72, ly: p.y + d * 0.72 + 5, align: 'right' }
      ];
      var pick = null, pickBox = null;
      for (var ci = 0; ci < cands.length; ci++) {
        var cd = cands[ci];
        var x1 = cd.align === 'left' ? cd.lx : (cd.align === 'right' ? cd.lx - tw : cd.lx - tw / 2);
        var box = { id: n.id, x1: x1 - 3, x2: x1 + tw + 3, y1: cd.ly - 13, y2: cd.ly + 4 };
        if (!clash(box, n.id)) { pick = cd; pickBox = box; break; }
      }
      if (!pick) {
        if (!it.force) return;                     // 撞满就让位（悬停/选中/搜索命中仍要画）
        var cd0 = cands[0];
        var x0 = cd0.lx - tw / 2;
        pick = cd0;
        pickBox = { id: n.id, x1: x0 - 3, x2: x0 + tw + 3, y1: cd0.ly - 13, y2: cd0.ly + 4 };
      }
      boxes.push(pickBox);
      var bx = pickBox.x1 - 3, by = pickBox.y1, bw = (pickBox.x2 - pickBox.x1) + 6, bh = (pickBox.y2 - pickBox.y1) + 1;
      ctx.beginPath();
      if (ctx.roundRect) { ctx.roundRect(bx, by, bw, bh, 4); }
      else { ctx.rect(bx, by, bw, bh); }
      ctx.fillStyle = 'rgba(' + C.labelBg + ',' + (it.force ? C.labelBgForceA : C.labelBgA) + ')';
      ctx.fill();
      // 一圈细线：卡片与背景同色系时靠它把边界拎出来（浅色皮肤原本是「近白卡贴近白底」）
      ctx.strokeStyle = 'rgba(' + (C.labelLine || '127,127,127') + ',.55)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = it.force ? C.labelFgForce : (it.dim ? C.labelDim : C.labelFg);
      ctx.textAlign = pick.align;
      ctx.fillText(lbl, pick.lx, pick.ly);
    });
  }

  function hexA(hex, a) {
    // 设计令牌读出来是裸 "r,g,b"（--line / --warn / --text-dim 都是这种格式），
    //   直接按 hex 解析会得到 NaN ⇒ 交给 rgba() 拼，两种格式都能用（2026-12-03）
    if (hex.indexOf(',') >= 0) return 'rgba(' + hex + ',' + a + ')';
    var h = hex.replace('#', '');
    var r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
    return 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')';
  }

  function loop(t) {
    if (disposed) return;
    if (auto && !document.hidden) { ry += 0.0032; }
    // 主题切换（浅色/深色）时把图例点重刷一遍，画布本身每帧都会重新取色
    if (legendTheme !== isLightTheme()) paintLegend();
    draw();
    raf = requestAnimationFrame(loop);
  }

  // ---------- 交互 ----------
  let drag = null;
  function pos(ev) {
    var r = cv.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  }
  function pick(mx, my) {
    var best = null, bestD = 1e9;
    nodes.forEach(function (n) {
      var p = project(n);
      var rr = Math.max(6, n.r * p.s) + 6;
      var d = Math.hypot(p.x - mx, p.y - my);
      if (d < rr && d < bestD) { bestD = d; best = n; }
    });
    return best;
  }
  function onDown(ev) {
    drag = { x: ev.clientX, y: ev.clientY, ry: ry, rx: rx, moved: false };
    cv.setPointerCapture && cv.setPointerCapture(ev.pointerId);
  }
  function onMove(ev) {
    var p = pos(ev);
    if (drag) {
      var dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
      ry = drag.ry + dx * 0.006;
      rx = Math.max(-1.1, Math.min(1.1, drag.rx + dy * 0.005));
      return;
    }
    var n = pick(p.x, p.y);
    hover = n ? n.id : null;
    cv.style.cursor = n ? 'pointer' : 'grab';
  }
  function onUp(ev) {
    var wasDrag = drag && drag.moved;
    drag = null;
    if (wasDrag) return;
    var p = pos(ev);
    var n = pick(p.x, p.y);
    sel = n ? n.id : null;
    showDetail(n);
  }
  function onWheel(ev) {
    ev.preventDefault();
    zoom = Math.max(0.35, Math.min(9, zoom * (ev.deltaY > 0 ? 0.92 : 1.08)));
  }
  // 2026-10-27 审计⑤：点击/定位统一入口 —— 文件→预览面板，目录→资源管理器，失败退回系统打开

  // ---------- 项目记忆下钻（2026-11-11） ----------
  //   双击项目节点 → 读 <项目>\memory\_索引.json → 项目 / 分类 / 文档 三层；
  //   空白双击 / ESC / 返回 退出并还原视角。全程只读。
  // ---------- 人格核（2026-11-25） ----------
  //   人格场景不再画成普通绿点：核心 + 四枚瓣（她是谁 / 记得的事 / 聊过什么 / 答应没办）。
  //   瓣上的数是索引里的真实条数，不猜；一眼能看出「她记得多少、还欠几件」。
  window.addEventListener('keydown', onKey);

  bRot.addEventListener('click', function () {
    auto = !auto;
    bRot.classList.toggle('on', auto);
  });
  bReset.addEventListener('click', function () {
    ry = -0.35; rx = 0.18; zoom = fitZoom || 1.42; sel = null; hover = null; detail.classList.remove('on');
  });
  bReload.addEventListener('click', function () {
    introBoot = true;                 // 2026-10-27：重读 = 重读数据 + 重播一次入场动画
    bornAt = performance.now();
    load();
  });

  // ---------- 异常清单（2026-11-14） ----------
  //   用户原话：「出现悬空边 12，但我完全不知道原因，也没法通过页面功能处理」。
  //   所以这里把三个红标做成按钮：点开逐条给「谁 → 谁 / 缺哪个 id / 为什么 / 去哪儿看 / 怎么修」。
  //   只做两件真事：打开对应文件（只读）、重建索引（可再生产物，二击确认）；其余一律指路，不代改正文。

  var statAll = '';   // 全量统计文案（切回时还原）
  bMem.addEventListener('click', function () {
    onlyMem = !onlyMem;
    bMem.textContent = onlyMem ? '只看记忆 ✓' : '只看记忆';
    bMem.classList.toggle('on', onlyMem);
    if (onlyMem) {
      statAll = stat.textContent;
      var c = { area: 0, memory: 0, proMem: 0, chain: 0, doc: 0, chainSeg: 0 };
      nodes.forEach(function (n) {
        if (n.kind === 'area') c.area++;
        else if (n.kind === 'memory') c.memory++;
        else if (n.kind === 'promem') c.proMem += (n.docCount || 0);
        else if (n.kind === 'chain') { c.chain++; c.chainSeg += (n.total || 0); }
        else if (n.kind === 'doc') c.doc++;
        else if (n.kind === 'shareddoc') c.doc++;
      });
      stat.textContent = '只看记忆 · 场景 ' + c.area + ' · 私有记忆 ' + c.memory + ' · 项目记忆 ' + c.proMem + ' 篇 · 提交链 ' + c.chain + ' 条/' + c.chainSeg + ' 段 · 共享 ' + c.doc;
    } else if (statAll) {
      stat.textContent = statAll;
    }
  });
  bFx.addEventListener('click', function () {
    fx = !fx;
    bFx.textContent = '动效：' + (fx ? '开' : '关');
    bFx.classList.toggle('on', fx);
  });
  bFx.classList.toggle('on', fx);
  bLabel.addEventListener('click', function () {
    labelMode = (labelMode + 1) % 3;
    bLabel.textContent = '标签：' + ['自动', '全部', '关'][labelMode];
  });
  search.addEventListener('input', function () { q = String(search.value || '').trim().toLowerCase(); });
  cv.addEventListener('pointerdown', onDown);
  cv.addEventListener('pointermove', onMove);
  cv.addEventListener('pointerup', onUp);
  cv.addEventListener('dblclick', onDbl);
  cv.addEventListener('pointerleave', function () { hover = null; });
  cv.addEventListener('wheel', onWheel, { passive: false });
  bRot.classList.toggle('on', auto);

  var ro = null;
  try {
    ro = new ResizeObserver(function () { fit(); });
    ro.observe(body);
  } catch (e) { wbWarn(e) }
  fit();
  load();
  paintAutoHealth();
  raf = requestAnimationFrame(loop);

  // 后台自动写记忆后不刷面板 = 用户看到的永远是旧图。每 20 秒看 场景目录.json 的 generatedAt，
  // 变了就静默重读；正停在某个场景的某页时，重读后回到同一页，不把人踢回全局。
  var refreshing = false;
  var memWatcher = setInterval(function () {
    if (disposed || refreshing) return;
    paintAutoHealth();
    if (DRILL_STATE.drill && !DRILL_STATE.drillScene) return;   // 项目下钻不打断（它的数据不在 场景目录）
    // 项目记忆索引（memory\_索引.json）一重写体量就变：和场景目录一样静默重读，别让图上停在旧篇数
    var projIdx = projIdxPaths;
    var projChanged = false;
    Promise.all(projIdx.map(function (pp) { return statSize(pp); })).then(function (szs) {
      var sig = szs.join(',');
      projChanged = !!lastProjSig && sig !== lastProjSig;
      lastProjSig = sig;
    }).then(function () {
      return readText(ROOT + '\\场景目录.json');
    }).then(function (txt) {
      var data = null;
      try { data = txt ? JSON.parse(txt) : null; } catch (e) { data = null; }
      var gen = String((data && data.generatedAt) || '');
      var genChanged = !!(gen && gen !== lastSceneGen);
      if (!genChanged && !projChanged) return;
      var keepId = DRILL_STATE.drillScene ? DRILL_STATE.drillScene.id : '';
      var keepKey = keepId ? DRILL_STATE.drillPageKey : '';
      refreshing = true;
      var p = load();
      if (!p || !p.then) { refreshing = false; return; }
      p.then(function () {
        refreshing = false;
        if (!keepId) return;
        var n = nodes.filter(function (x) { return x.id === keepId; })[0];
        if (n) enterSceneDrill(n, keepKey);
      }).catch(function (e) { refreshing = false; wbWarn(e, 'neuron.watch') });
    }).catch(function (e) { wbWarn(e, 'neuron.watch') });
  }, 20000);

  delete body.dataset.neuronDone;
  return function () {
    disposed = true;
    if (memWatcher) clearInterval(memWatcher);
    if (raf) cancelAnimationFrame(raf);
    if (ro) { try { ro.disconnect(); } catch (e) { wbWarn(e) } }
    cv.removeEventListener('pointerdown', onDown);
    cv.removeEventListener('pointermove', onMove);
    cv.removeEventListener('pointerup', onUp);
    cv.removeEventListener('dblclick', onDbl);
    window.removeEventListener('keydown', onKey);
    cv.removeEventListener('wheel', onWheel);
    body.innerHTML = '';
  };
};
