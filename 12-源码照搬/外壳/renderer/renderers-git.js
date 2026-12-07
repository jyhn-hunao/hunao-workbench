// 渲染分区 · git（从 renderers.js 拆出 · 2026-11-27 · M2）
//
// 本组面板：git
// 为什么按领域一个文件：renderers.js 已 2.9 万行，改一个面板就是一整文件 diff；
//   同领域的面板一起改、一起 review、一起回滚，比一个类型一个碎文件好找。
//
// ⚠ 本文件**不声明** var renderers = {}（那是 renderers.js 的活），只往上面挂 type；
// ⚠ 顶层声明一律 function，不用 const/let —— ⟳ 会带时间戳重复加载本文件，重复声明会直接报错；
// ⚠ 加载顺序：renderers.js 在前（建对象 + 共享 helper），本文件在后（挂 type）。
//
/* global el, renderers, wbWarn */
renderers.git = function (body, meta) {
  var repo = String((meta && meta.repo) || '').trim();
  // 当前场景 / AI 面板（2026-12-03）：用来问「现在钉的是哪个项目、它有哪些子仓」
  //   meta.projectPanel = 项目下拉所在的 AI 面板 id（程序开发是 cd-ai）；没写就交给 sceneProjects 自己挑
  var gitScene = String((meta && meta.scenario) || '');
  var gitProjectPanel = String((meta && meta.projectPanel) || '');
  body.innerHTML = '';

  var wrap = el('div', 'g-wrap');
  // ── 工具栏 ──
  var tb = el('div', 'g-tb');
  var btnRefresh = el('button', 'g-ico', '⟳'); btnRefresh.title = '刷新（分支 / 变更 / 历史）';
  // 分支按钮里带 ↑/↓ 计数（2026-11-18）：原来 ahead/behind 只藏在分支下拉里，面板上根本看不见
  //   「远程落后几条」，所以点完「获取」像什么都没发生；现在取完直接在工具栏上变数字。
  var btnBranch = el('button', 'g-branch');
  var brName = el('span', 'g-br-name', '⎇ …');
  var brTrack = el('span', 'g-br-track', '');
  btnBranch.appendChild(brName); btnBranch.appendChild(brTrack);
  btnBranch.title = '切换分支（↑ = 本地未推送，↓ = 远程未拉取）';
  var filter = document.createElement('input');
  filter.className = 'g-filter';
  filter.placeholder = '过滤提交（摘要 / 作者 / hash）';
  filter.spellcheck = false;
  // 「更新 / 获取」用文字常驻，不再只藏右键菜单 / ⇣ 图标（核心入口必须看得见）：
  //   更新 = fetch + 自动合并（无冲突直接合）；获取 = 只更新远程引用，不动工作区与本地分支。
  var btnUpdate = el('button', 'g-txt', '更新'); btnUpdate.title = '拉取当前分支的远程更新：没冲突直接合并，有冲突列出文件（不覆盖本地改动）';
  var btnFetch = el('button', 'g-txt', '获取'); btnFetch.title = '只取当前分支跟踪的远端引用，不动工作区、不改本地分支';
  tb.appendChild(btnRefresh); tb.appendChild(btnBranch); tb.appendChild(filter); tb.appendChild(btnUpdate); tb.appendChild(btnFetch);

  // ── 当前项目的仓库条（2026-12-03）──
  // 为什么放在工具栏下面单独一行：grape 这类伞目录根不是 git 仓库，真正要提交的是下面的子仓。
  //   ① 多仓 / 面板还指着别的项目时，这里常驻显示「仓库 · grape-ui ▾」，点一下就能换；
  //   ② 项目不是 git 仓库也明说（面板仍显示旧仓库，别让人以为这是当前项目的改动）；
  //   ③ 单一仓库的普通项目不占地方（与旧界面完全一致）。
  var repoBar = el('div', 'g-repobar');
  var repoBtn = el('button', 'g-repo-btn');
  var repoNameEl = el('span', 'g-repo-name', '');
  var repoHintEl = el('span', 'g-repo-hint', '');
  repoBtn.appendChild(el('span', 'g-repo-tag', '仓库'));
  repoBtn.appendChild(repoNameEl);
  repoBtn.appendChild(repoHintEl);
  repoBar.appendChild(repoBtn);
  repoBar.style.display = 'none';

  // ── 选项卡 ──
  var tabs = el('div', 'g-tabs');
  var tabChanges = el('button', 'g-tab is-on', '变更');
  var tabLog = el('button', 'g-tab', '历史');
  tabs.appendChild(tabChanges); tabs.appendChild(tabLog);

  var paneChanges = el('div', 'g-pane g-pane-chg');
  var paneLog = el('div', 'g-pane');
  // 变更页拆两盒（2026-11-17 宿主：「提交区域固定在面板的底部，给上面的区域有留白空间」）：
  //   上半 chScroll = 变更单栏 / 摘要 / 分组 / 文件行，自己滚；下半 chDock = 提交区，不跟着滚、永远贴面板底。
  //   以前提交区是整块 .g-pane 里的 sticky：文件少时 sticky 不生效，提交框就紧贴列表，下面空一大片。
  var chScroll = el('div', 'g-chscroll');
  var chDock = el('div', 'g-chdock');
  paneChanges.appendChild(chScroll);
  paneChanges.appendChild(chDock);
  paneLog.style.display = 'none';

  wrap.appendChild(tb); wrap.appendChild(repoBar); wrap.appendChild(tabs); wrap.appendChild(paneChanges); wrap.appendChild(paneLog);
  body.appendChild(wrap);

  var pop = el('div', 'g-pop');
  pop.style.display = 'none';
  wrap.appendChild(pop);

  var dead = false, data = null, tab = 'changes', sel = '', detail = null, busy = false, picker = false;
  var project = null;                 // 当前项目（sceneProjects 的 current）：name / root / gitRepos / gitRepo
  var detailSel = '', detailSelHash = '';   // 历史详情文件树里当前选中的文件（单击选中，F4 查看）
  var picked = {}, draftMsg = '', amendOn = false, committing = false;
  var commitUI = null;                // 当前提交框里的两颗按钮（提交中只改它们，不整块重建，见 paintCommitBusy）
  var pullConflict = null;            // 拉取预检发现的冲突（还没动工作区）；合并现场冲突看 data.merge
  // 双击变更文件看什么（2026-11-17 宿主：「要可选择两种方式查看…默认为直接查看文件」）：
  //   'file' = 直接看工作区文件内容（默认）；'diff' = 看改动视图。记在 localStorage，切面板还在。
  var openMode = 'file';
  try { if (localStorage.getItem('app.git.openMode') === 'diff') openMode = 'diff'; } catch (e) { wbWarn(e); }
  var viewRev = '', logData = null;
  // 变更单 / 不参与提交（2026-11-17）：配置落 外壳\data\git-变更单.json，按仓库绝对路径分桶。
  //   cfg = 当前仓库这一份；active = 'all'（全部）| 'default'（未归组）| 某个变更单 id。
  var cfgAll = { v: 1, repos: {} };
  var cfg = { lists: [], active: 'all', exclude: [], drafts: { all: '', default: '' } };
  var cfgLoaded = false;
  var cfgRepoKey = '';                // 当前 cfg 读自哪个仓库（读成功才写这个键）：空 = 还没读回来，禁止回写
  var repoEpoch = 0;                  // 仓库代次：切项目后，上一仓库还在飞的读取 / 保存结果一律作废
  var popMode = '', popBtn = null, scopeBtn = null;
  var cfgTimer = 0, cfgSaving = false, cfgAgain = false;
  var draftTimer = 0;
  var curModal = null;                 // 打开中的卡片层（变更单管理 / 不提交规则 / 移动文件）
  var draggingPath = '';               // 正在拖的文件（拖到组头上就归进去）
  var collapsed = {};                  // 用户手动折叠过的组（没记录的组：空组默认折叠，有文件默认展开）
  // 自动刷新（2026-11-17 宿主：「分支的提交更新不会实时刷新」）：
  //   以前只有「打开面板」和「点 ⟳」两个时机读 git ⇒ AI 会话或用命令行提交完，面板还停在旧样子。
  //   每 2 秒只 stat 几个 .git 文件的 mtime+size 当指纹（子毫秒级），指纹变了才真跑 git；
  //   另配 20 秒一次的全量读，兜住工作区改动与「几分钟前」这类相对时间。
  var liveTimer = 0, slowTimer = 0, liveBusy = false, liveSig = '', gitStamp = '';
  function api() { return (window.app && window.app.git) || null; }
  function msg(t) { var d = el('div', 'g-msg', t); wrap.appendChild(d); setTimeout(function () { if (d.parentNode) d.remove(); }, 6000); }
  // 工具栏分支标签：名字 + ↑/↓ 计数（见 btnBranch 旁说明）
  function paintHead(r) {
    var name = (r && (r.current || r.branch)) || '?';
    brName.textContent = '⎇ ' + name;
    var ah = Number((r && r.ahead) || 0), bh = Number((r && r.behind) || 0);
    brTrack.textContent = (ah ? '↑' + ah : '') + (bh ? (ah ? ' ' : '') + '↓' + bh : '');
    brTrack.className = 'g-br-track' + (bh ? ' is-behind' : (ah ? ' is-ahead' : ''));
    brTrack.title = bh ? ('远程还有 ' + bh + ' 条没拉下来') : (ah ? ('本地有 ' + ah + ' 条没推上去') : '与上游一致');
  }
  /* ---------- 当前项目 / 子仓选择（2026-12-03）---------- */
  // 后端口径见 外壳\project-switch.js 的 gitReposOf：根是仓库用根；否则取一级子仓；多仓时用 项目.json 的 gitRepo。
  // 这里只做两件事：把「现在跟的是哪个仓 / 项目还有哪些仓」画出来；选中后交给 scene:project-git-repo 落盘。
  function baseName(p) {
    var s = String(p || '').replace(/[\\/]+$/, '');
    return s.split(/[\\/]/).pop() || s;
  }
  function inRepos(key) {
    var repos = (project && Array.isArray(project.gitRepos)) ? project.gitRepos : [];
    for (var i = 0; i < repos.length; i++) if (repoKey(repos[i]) === repoKey(key)) return true;
    return false;
  }
  function paintRepoBar() {
    if (dead) return;
    if (!project) { repoBar.style.display = 'none'; return; }
    var repos = Array.isArray(project.gitRepos) ? project.gitRepos : [];
    var curIn = inRepos(repo);
    if (!repos.length) {
      // 项目根不是仓库：必须明说，否则面板里显示的改动全是旧仓库的（最容易误提交）
      repoBar.style.display = 'flex';
      repoBtn.disabled = true;
      repoBtn.className = 'g-repo-btn is-missing';
      repoNameEl.textContent = '「' + project.name + '」不是 git 仓库';
      repoHintEl.textContent = repo ? ('面板仍显示 ' + baseName(repo)) : '';
      repoBtn.title = '项目根：' + project.root + '\n这里没有 .git；面板显示的是别的仓库，提交前先看清';
      return;
    }
    if (curIn && repos.length === 1) { repoBar.style.display = 'none'; return; }
    repoBar.style.display = 'flex';
    repoBtn.disabled = false;
    repoBtn.className = 'g-repo-btn' + (curIn ? '' : ' is-missing');
    repoNameEl.textContent = curIn ? baseName(repo) : ('未选（' + project.name + ' 有 ' + repos.length + ' 个仓）');
    repoHintEl.textContent = curIn ? '▾' : '选择 ▾';
    repoBtn.title = curIn
      ? '当前项目「' + project.name + '」有 ' + repos.length + ' 个仓库，点此切换'
      : 'Git 面板还指着 ' + repo + '；给「' + project.name + '」选一个子仓（选中后记住，切项目自动跟）';
  }
  function openRepoPop() {
    if (!project) return;
    var repos = Array.isArray(project.gitRepos) ? project.gitRepos : [];
    if (!repos.length) return;
    if (picker && popMode === 'repo') { closePop(); return; }
    picker = true; popMode = 'repo'; popBtn = repoBtn;
    pop.innerHTML = '';
    pop.style.width = '380px';
    pop.style.left = '8px';
    pop.style.maxHeight = '60%';
    pop.style.top = Math.max(0, tb.offsetHeight + repoBar.offsetHeight + 2) + 'px';
    closeMenu();
    pop.appendChild(el('div', 'g-pop-head', '项目「' + project.name + '」的仓库'));
    var curKey = repoKey(repo);
    repos.forEach(function (p) {
      var row = el('div', 'g-pop-row' + (repoKey(p) === curKey ? ' is-cur' : ''));
      row.appendChild(el('span', 'g-pop-check', repoKey(p) === curKey ? '✓' : ''));
      row.appendChild(el('span', 'g-pop-name', baseName(p)));
      var rel = p.indexOf(project.root) === 0 ? p.slice(project.root.length).replace(/^[\\/]+/, '') : p;
      row.appendChild(el('span', 'g-pop-when', rel));
      row.title = p;
      row.addEventListener('click', function () { chooseRepo(p); });
      pop.appendChild(row);
    });
    pop.appendChild(el('div', 'g-pop-hint', '选中后记住这个项目用的仓；切到别的项目再切回来会自动跟'));
    pop.style.display = 'block';
  }
  async function chooseRepo(p) {
    if (!project) { closePop(); return; }
    closePop();
    if (repoKey(p) === repoKey(repo)) return;
    var app = window.app;
    if (!app || typeof app.sceneProjectGitRepo !== 'function') {
      tip('这个版本还没有仓库切换通道（重启工作台后再试）', true);
      return;
    }
    var r = null;
    try { r = await app.sceneProjectGitRepo(gitScene, gitProjectPanel, p); }
    catch (e) { r = { ok: false, err: String((e && e.message) || e) }; }
    if (!r || !r.ok) { tip('切换仓库失败：' + ((r && r.err) || '未知原因'), true); return; }
    // 后端已经把场景 json / 项目.json 写好；这里只换当前面板并重读（不重建场景）
    project.gitRepo = p;
    setRepo(p);
    if (r.warnings && r.warnings.length) tip(r.warnings.join('；'), true, 8000);
    else tip('已切到仓库：' + baseName(p) + '（项目「' + project.name + '」下次自动跟）', false, 4000);
  }
  function loadProject() {
    if (dead || !gitScene || !window.app || typeof window.app.sceneProjects !== 'function') return;
    Promise.resolve(window.app.sceneProjects(gitScene, gitProjectPanel)).then(function (r) {
      if (dead) return;
      project = (r && r.ok && r.current) ? r.current : null;
      paintRepoBar();
    }).catch(function (e) { wbWarn(e); });
  }
  /* ---------- 变更单（自定义命名的文件分组）+ 不参与提交 ---------- */
  // 2026-11-17 宿主：「idea 里的 new changelist，这样我自己区分出文件」+「指定某个区域的文件不参与提交」。
  //   ① 变更单 = 一组路径的命名集合，只决定「变更」页签显示哪些文件、提交哪些文件，不动 git 索引；
  //      没归进任何单的文件算「未归组」，active='all' 时就是原来的全部列表。
  //   ② 不参与提交 = 路径规则（目录前缀 / 单文件 / 通配），命中的文件照样列出来（置灰 + ⊘ 徽标），
  //      但勾选框禁用、提交时强制过滤 —— 防手滑，不代替 .gitignore。
  //   ③ 配置只存本机（外壳\data\git-变更单.json，按仓库分桶），不写进仓库、不跟 git 走。
  function tip(t, bad, ms) {
    try {
      if (typeof window.__tbsToast === 'function') { window.__tbsToast(t, !!bad, ms || (bad ? 8000 : 2600)); return; }
    } catch (e) { wbWarn(e); }
    msg(t);
  }
  /* ---------- 工具栏「更新 / 获取」的进行中反馈（2026-11-19）---------- */
  //   宿主原话：「拉取远程分支 / 更新的时候没有反馈，以为卡住了，会去重复点」。
  //   原因：这两个动作都要走网络（fetch 十几秒到两分钟），原来只发一条 2.6 秒就消失的通知，
  //         按钮本身一个字都不变 ⇒ 眼睛看不出「点到了没有、还在不在跑」，自然会再点一次。
  //   现在三件事一起做：
  //     ① 点下去当场变：按钮禁用 + 转圈 + 文案「更新中…」，3 秒后每秒带上已跑秒数（说明它还活着）
  //     ② 跑完还原文案，结果另发一条通知（失败 ≥8 秒、可点关闭）
  //     ③ 跑着的时候再点，回一句「还在跑（已 N 秒），不用重复点」—— 不让第二次点击像没反应
  var runTask = null;                     // { name, at, btn, text0, title0, timer }
  function runSecs() { return runTask ? Math.floor((Date.now() - runTask.at) / 1000) : 0; }
  function paintRun() {
    if (!runTask || !runTask.btn) return;
    var n = runSecs();
    if (n < 3) return;                    // 前 3 秒只留「更新中…」：秒数还没意义，也免得一闪一闪
    runTask.btn.textContent = runTask.name + '中 ' + n + 's';
    runTask.btn.title = '正在' + runTask.name + '（已 ' + n + ' 秒），跑完会提示；别重复点';
  }
  // beginRun：禁用按钮是**重复点的第一道闸**（disabled 后 click 根本不触发），转圈 + 秒数是第二道。
  function beginRun(btn, name, startMsg) {
    runTask = {
      name: name, at: Date.now(), btn: btn || null,
      text0: btn ? btn.textContent : '', title0: btn ? btn.title : '', timer: 0
    };
    if (btn) {
      btn.disabled = true;
      btn.classList.add('is-run');
      btn.textContent = name + '中…';
      btn.title = '正在' + name + '，跑完会提示；别重复点';
    }
    runTask.timer = setInterval(paintRun, 1000);
    tip(startMsg || ('开始' + name + '（可能要几十秒，按钮变灰是正常的）…'), false, 8000);
  }
  function endRun() {
    if (!runTask) return;
    if (runTask.timer) clearInterval(runTask.timer);
    var b = runTask.btn;
    if (b) {
      b.textContent = runTask.text0 || (runTask.name === '获取' ? '获取' : '更新');
      b.title = runTask.title0 || '';
      b.classList.remove('is-run');
      b.disabled = false;
    }
    runTask = null;
  }
  // 正在跑别的 git 操作时再点按钮：说清「是谁在跑、跑了多久」，而不是一句含糊的「还没干完」。
  function busyHint() {
    if (runTask) {
      tip('「' + runTask.name + '」还在跑（已 ' + Math.max(1, runSecs()) + ' 秒），不用重复点；跑完会自动提示结果', false, 6000);
      return;
    }
    tip('上一件事还没干完，等它结束', false, 5000);
  }
  function cfgApi() {
    var a = api();
    return (a && a.listsGet && a.listsSet) ? a : null;
  }
  function cleanName(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, 24); }
  // 仓库路径当分桶键用：大小写 / 正反斜杠 / 末尾斜杠都认成同一个仓库。
  //   2026-12-02 宿主：「切换项目后所有变更单都一样」——切仓库只改了 repo 变量，没重读该仓库那一桶配置；
  //   顺带把路径写法统一，别让 D:\x 与 d:/x/ 各存一份变更单。
  function repoKey(p) {
    return String(p == null ? '' : p).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  }
  // 在 cfgAll.repos 里找当前仓库的桶：JSON 里存的键可能是旧写法（大小写 / 斜杠不同），按归一后相等认
  function cfgBoxFor(key) {
    var k = repoKey(key);
    if (!k) return null;
    var repos = (cfgAll && cfgAll.repos && typeof cfgAll.repos === 'object' && !Array.isArray(cfgAll.repos)) ? cfgAll.repos : {};
    var keys = Object.keys(repos);
    for (var i = 0; i < keys.length; i++) if (repoKey(keys[i]) === k) return repos[keys[i]];
    return null;
  }
  function uid() { return 'l' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function findIn(lists, id) {
    for (var i = 0; i < (lists || []).length; i++) if (lists[i].id === id) return lists[i];
    return null;
  }
  function findList(id) { return findIn(cfg.lists, id); }
  function listOfPath(p) {
    for (var i = 0; i < cfg.lists.length; i++) if (cfg.lists[i].files.indexOf(p) >= 0) return cfg.lists[i];
    return null;
  }
  function listName(id) {
    if (id === 'default') return '未归组';
    var l = findList(id);
    return l ? l.name : '全部';
  }
  // 路径规则：目录前缀（"12-源码照搬/引擎数据/" 带不带结尾 / 都认）、单文件、含 * ? 的通配。
  //   通配里没有 / 就只比文件名（*.log 能盖住任意目录），有 / 就比整条仓库相对路径。
  function ruleHit(path, rule) {
    var p = String(path == null ? '' : path).replace(/\\/g, '/');
    var r = String(rule == null ? '' : rule).replace(/\\/g, '/').replace(/^\.\//, '').trim().replace(/\/+$/, '');
    if (!r) return false;
    if (r.indexOf('*') >= 0 || r.indexOf('?') >= 0) {
      var esc = r.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
      var re = new RegExp('^' + esc + '$');
      var base = p.slice(p.lastIndexOf('/') + 1);
      return re.test(r.indexOf('/') < 0 ? base : p);
    }
    return p === r || p.indexOf(r + '/') === 0;
  }
  function skipRule(path) {
    for (var i = 0; i < cfg.exclude.length; i++) if (ruleHit(path, cfg.exclude[i])) return cfg.exclude[i];
    return '';
  }
  function isSkip(path) { return !!skipRule(path); }
  // 合并没收尾时，未解决的文件只交给上方「合并未完成」卡处理；
  //   不再混进普通变更列表 —— 否则会被当成「已暂存/新文件」误勾、误提交。
  function mergePaths() {
    var s = {};
    if (data && data.merge && data.merge.active) (data.merge.files || []).forEach(function (f) { s[f.path] = 1; });
    return s;
  }
  function visibleChanges() {
    var ch = (data && data.changes) || [];
    var mp = mergePaths();
    if (Object.keys(mp).length) ch = ch.filter(function (c) { return !mp[c.path]; });
    if (cfg.active === 'all') return ch;
    if (cfg.active === 'default') return ch.filter(function (c) { return !listOfPath(c.path); });
    var l = findList(cfg.active);
    if (!l) return ch;
    return ch.filter(function (c) { return l.files.indexOf(c.path) >= 0; });
  }
  // 当前仓库的口径数字（下拉 / 组头 / 提交区都用这一套，避免三处各算一遍）
  function countOfList(l) {
    var mp = mergePaths();
    return ((data && data.changes) || []).filter(function (c) { return !mp[c.path] && l.files.indexOf(c.path) >= 0; }).length;
  }
  function unassignedCount() {
    var mp = mergePaths();
    return ((data && data.changes) || []).filter(function (c) { return !mp[c.path] && !listOfPath(c.path); }).length;
  }
  function groupKeyOf(c) {
    var l = listOfPath(c.path);
    return l ? l.id : 'default';
  }
  function checkedFiles() {
    return visibleChanges().filter(function (c) { return picked[c.path] === true && !isSkip(c.path); });
  }
  // 每个变更单（含未归组）都有自己的提交信息草稿：切组时自动换，不会把上一组的话带过来
  function draftOf(id) {
    if (id === 'default') return String(cfg.drafts.default || '');
    var l = findList(id);
    return l ? String(l.msg || '') : String(cfg.drafts.all || '');
  }
  function stashDraft() {
    if (cfg.active === 'default') { cfg.drafts.default = draftMsg; return; }
    var l = findList(cfg.active);
    if (l) l.msg = draftMsg; else cfg.drafts.all = draftMsg;
  }
  function clearDraft() {
    if (cfg.active === 'default') cfg.drafts.default = '';
    else {
      var l = findList(cfg.active);
      if (l) l.msg = ''; else cfg.drafts.all = '';
    }
    draftMsg = '';
  }
  // 变更列表分组：命名变更单按创建顺序在前，未归组永远在最后（全部视图里连空组也画出来，空组是拖拽落点）
  function buildGroups(ch) {
    var groups = [];
    cfg.lists.forEach(function (l) {
      groups.push({
        key: l.id, name: l.name, list: l,
        files: ch.filter(function (c) { return l.files.indexOf(c.path) >= 0; })
      });
    });
    groups.push({
      key: 'default', name: '未归组', list: null,
      files: ch.filter(function (c) { return !listOfPath(c.path); })
    });
    if (cfg.active === 'default') return groups.filter(function (g) { return g.key === 'default'; });
    if (cfg.active !== 'all') return groups.filter(function (g) { return g.key === cfg.active; });
    return groups;
  }
  function isCollapsed(g) {
    var v = collapsed[g.key];
    return v === undefined ? !g.files.length : !!v;
  }
  // 变更表刷新后收口：文件已经不在改动里了，就从变更单里摘掉（别让旧路径越攒越多）
  function pruneLists(changes) {
    var alive = {};
    (changes || []).forEach(function (c) { alive[c.path] = 1; });
    var dirty = false;
    cfg.lists.forEach(function (l) {
      var next = l.files.filter(function (p) { return alive[p]; });
      if (next.length !== l.files.length) { l.files = next; dirty = true; }
    });
    if (dirty) saveCfg();
  }
  function sanitizeCfg(one) {
    var out = { lists: [], active: 'all', exclude: [], drafts: { all: '', default: '' } };
    if (!one || typeof one !== 'object') return out;
    (Array.isArray(one.lists) ? one.lists : []).forEach(function (l) {
      if (!l || typeof l !== 'object') return;
      var name = cleanName(l.name);
      if (!name) return;
      var id = String(l.id || uid());
      if (findIn(out.lists, id)) id = uid();
      // 文件路径统一成 git 的写法（正斜杠），手改过 JSON 也不会对不上
      var seenF = {}, files = [];
      (Array.isArray(l.files) ? l.files : []).forEach(function (p) {
        if (typeof p !== 'string') return;
        var v = p.replace(/\\/g, '/');
        if (!v || seenF[v]) return;
        seenF[v] = 1;
        files.push(v);
      });
      out.lists.push({ id: id, name: name, files: files, msg: String(l.msg || '').slice(0, 2000) });
    });
    var act = String(one.active || 'all');
    out.active = (act === 'all' || act === 'default' || !!findIn(out.lists, act)) ? act : 'all';
    var seen = {};
    (Array.isArray(one.exclude) ? one.exclude : []).forEach(function (r) {
      var v = String(r || '').replace(/\\/g, '/').replace(/^\.\//, '').trim().replace(/\/+$/, '');
      if (!v || seen[v]) return;
      seen[v] = 1;
      out.exclude.push(v);
    });
    out.exclude = out.exclude.slice(0, 100);
    var dr = (one.drafts && typeof one.drafts === 'object') ? one.drafts : {};
    out.drafts = {
      all: String(dr.all || '').slice(0, 2000),
      default: String(dr.default || '').slice(0, 2000)
    };
    return out;
  }
  async function loadCfg() {
    var ep = repoEpoch;
    cfgLoaded = true;
    cfgRepoKey = '';
    var a = cfgApi();
    cfg = { lists: [], active: 'all', exclude: [], drafts: { all: '', default: '' } };
    draftMsg = '';
    if (!a) return;    // 旧预加载：配置只在内存里，功能照用，重启即失
    var r = null;
    try { r = await a.listsGet(); } catch (e) { wbWarn(e); }
    // 读配置的这几百毫秒里用户切了项目：这份结果属于旧仓库，直接丢，别拿它画新仓库
    if (dead || ep !== repoEpoch) return;
    if (!r || !r.ok) return;      // 没读回来：保持空配置但**不回写**，别拿空表把盘上的变更单盖掉
    if (r.data && typeof r.data === 'object') cfgAll = r.data;
    if (!cfgAll.repos || typeof cfgAll.repos !== 'object' || Array.isArray(cfgAll.repos)) cfgAll.repos = {};
    cfg = sanitizeCfg(cfgBoxFor(repo));    // 只取当前仓库那一桶（切项目后必须重取，不能沿用上一仓库的）
    cfgRepoKey = repoKey(repo);
    draftMsg = draftOf(cfg.active);
    if (data && data.ok) { pruneLists(data.changes); renderChanges(); }
  }
  function saveCfg() {
    if (cfgTimer) clearTimeout(cfgTimer);
    cfgTimer = setTimeout(function () { flushCfg(); }, 250);
  }
  async function flushCfg() {
    cfgTimer = 0;
    var a = cfgApi();
    if (!a) return;
    // 配置还没读回来 / 读回来的是别的仓库 ⇒ 不回写：否则会用空表把盘上那一仓库的变更单盖掉
    if (cfgRepoKey !== repoKey(repo)) return;
    var ep = repoEpoch, key = repo;      // 先摁住「这份配置属于哪个仓库」：await 期间可能已经切了项目
    var one = { lists: cfg.lists, active: cfg.active, exclude: cfg.exclude, drafts: cfg.drafts };
    if (cfgSaving) { cfgAgain = true; return; }
    cfgSaving = true;
    var r = null;
    try { r = await a.listsSet(key, one); } catch (e) { r = { ok: false, err: String((e && e.message) || e) }; }
    cfgSaving = false;
    if (!r || !r.ok) { tip('✗ 变更单没存上：' + ((r && r.err) || '未知错误'), true); return; }
    if (cfgAgain) {
      cfgAgain = false;
      if (ep === repoEpoch) flushCfg();   // 已经切了项目：这次迟到的补写属于旧仓库，丢掉（新仓库会自己重读）
    }
  }
  // git 的 porcelain 状态码是两位（X = 暂存区，Y = 工作区），未跟踪是 "??"、忽略是 "!!"；
  // 面板一行只放得下一个字母，先归一，否则 14px 的窄格里会挤成 "??"（宿主：前面的问号是什么）。
  // 冲突（未合并）码：DD/AU/UD/UA/DU/AA/UU —— 两个字母都是「两版对比」的意思，不能只取首字母
  function isUnmergedCode(c) {
    return /^(DD|AU|UD|UA|DU|AA|UU)$/.test(String(c == null ? '' : c).replace(/\s+/g, ''));
  }
  function stLetter(c) {
    var s = String(c == null ? '' : c).replace(/\s+/g, '');
    if (!s) return '·';
    if (isUnmergedCode(s)) return 'X';
    if (s === '??') return 'U';
    if (s === '!!') return '!';
    return s.charAt(0);
  }
  function codeCls(c) {
    var s = stLetter(c);
    if (s === 'X') return 'is-err';
    if (s === 'M') return 'is-mod';
    if (s === 'A' || s === 'U' || s === '?') return 'is-new';
    if (s === 'D') return 'is-del';
    if (s === 'R' || s === 'C') return 'is-ren';
    return '';
  }
  // 状态字母的中文语义：鼠标停在小格子上给一句人话，并把 git 的原始 XY 码一并写进去
  function stWord(c) {
    var s = stLetter(c);
    var raw = String(c == null ? '' : c).replace(/\s+/g, '');
    var w = s === 'X' ? '冲突（还没解决）'
      : s === 'M' ? '已修改（未提交）'
      : s === 'A' ? '新增（已暂存）'
        : s === 'D' ? '已删除'
          : s === 'R' ? '重命名'
            : s === 'C' ? '复制'
              : s === 'U' ? '未跟踪（新文件，还没 git add）'
                : s === '!' ? '被 git 忽略'
                  : 'git 状态未知';
    return w + (raw && raw !== s ? '（git 原码 ' + raw + '）' : '');
  }
  // 文件类型徽标：给变更 / 历史详情的行首加一个短扩展名标签（JS / VUE / PY …）。
  //   为什么不用 emoji 图标：不同机器字形不一致，深浅两套皮肤里还会花；标签文字本身最可靠，
  //   颜色只做辅助（色觉障碍也读得出是哪种文件）。颜色仍只走设计令牌，见 styles.css 的 .g-ext。
  var EXT_BADGE = {
    js: ['JS', 'is-js'], jsx: ['JSX', 'is-js'], mjs: ['JS', 'is-js'], cjs: ['JS', 'is-js'],
    ts: ['TS', 'is-py'], tsx: ['TSX', 'is-py'], mts: ['TS', 'is-py'], cts: ['TS', 'is-py'],
    vue: ['VUE', 'is-vue'], svelte: ['SVEL', 'is-vue'], astro: ['ASTRO', 'is-vue'],
    py: ['PY', 'is-py'], pyw: ['PY', 'is-py'], ipynb: ['NB', 'is-py'],
    java: ['JAVA', 'is-red'], kt: ['KT', 'is-red'], kts: ['KT', 'is-red'], scala: ['SCALA', 'is-red'],
    go: ['GO', 'is-vue'], rs: ['RS', 'is-red'], rb: ['RB', 'is-red'], php: ['PHP', 'is-py'],
    cs: ['CS', 'is-py'], c: ['C', 'is-py'], h: ['H', 'is-py'], cpp: ['C++', 'is-py'], cc: ['C++', 'is-py'], hpp: ['H++', 'is-py'],
    css: ['CSS', 'is-py'], scss: ['SCSS', 'is-py'], less: ['LESS', 'is-py'], sass: ['SASS', 'is-py'],
    html: ['HTML', 'is-red'], htm: ['HTML', 'is-red'], wxml: ['WXML', 'is-vue'], xhtml: ['HTML', 'is-red'],
    json: ['JSON', 'is-dim'], jsonc: ['JSON', 'is-dim'], json5: ['JSON', 'is-dim'],
    yml: ['YML', 'is-dim'], yaml: ['YML', 'is-dim'], toml: ['TOML', 'is-dim'],
    xml: ['XML', 'is-dim'], ini: ['INI', 'is-dim'], cfg: ['CFG', 'is-dim'], conf: ['CONF', 'is-dim'],
    md: ['MD', 'is-dim'], markdown: ['MD', 'is-dim'], txt: ['TXT', 'is-dim'], log: ['LOG', 'is-dim'],
    sql: ['SQL', 'is-vue'], sh: ['SH', 'is-dim'], bash: ['SH', 'is-dim'], bat: ['BAT', 'is-dim'],
    cmd: ['CMD', 'is-dim'], ps1: ['PS1', 'is-dim'], vbs: ['VBS', 'is-dim'],
    svg: ['SVG', 'is-red'], png: ['IMG', 'is-dim'], jpg: ['IMG', 'is-dim'], jpeg: ['IMG', 'is-dim'],
    gif: ['IMG', 'is-dim'], webp: ['IMG', 'is-dim'], bmp: ['IMG', 'is-dim'], ico: ['ICO', 'is-dim'],
    mp4: ['VID', 'is-dim'], mp3: ['AUD', 'is-dim'], wav: ['AUD', 'is-dim'], pdf: ['PDF', 'is-red'],
    doc: ['DOC', 'is-dim'], docx: ['DOC', 'is-dim'], xls: ['XLS', 'is-dim'], xlsx: ['XLS', 'is-dim'],
    ppt: ['PPT', 'is-dim'], pptx: ['PPT', 'is-dim'], zip: ['ZIP', 'is-dim'], gitignore: ['GIT', 'is-dim'],
    gitattributes: ['GIT', 'is-dim'], env: ['ENV', 'is-dim'], lock: ['LOCK', 'is-dim']
  };
  function extBadge(path) {
    var m = /\.([A-Za-z0-9_]+)$/.exec(String(path || ''));
    var ext = m ? m[1].toLowerCase() : '';
    var hit = EXT_BADGE[ext];
    var label = hit ? hit[0] : (ext ? ext.slice(0, 5).toUpperCase() : '·');
    var b = el('span', 'g-ext ' + (hit ? hit[1] : 'is-dim'), label);
    b.title = ext ? ('文件类型：.' + ext) : '没有扩展名';
    return b;
  }

  /* ---------- 变更 ---------- */
  // 视觉分层（2026-11-17 按「太反人类了」重做）：
  //   ① 顶部 scope 栏：当前变更单 + 新建 + 不提交规则入口；
  //   ② 每个变更单一个组头（组级全选 / 折叠 / 提交 / ⋯），组内再按 已暂存 / 未暂存 / 未跟踪 画小子头；
  //   ③ 每行 = 勾选框 + 彩色状态块 + 类型徽标 + 暗目录 + 亮文件名，只给「⊘ 不提交」挂行尾徽标；
  //   ④ 底部 sticky 提交区，跟着当前变更单走，草稿也按组分开存。
  //   颜色一律走设计令牌（--warn/--ok/--err/--accent），浅色主题自动跟随。
  function stageGroup(code) {
    var raw = String(code == null ? '' : code);
    if (isUnmergedCode(raw)) return 'unstaged';          // 冲突文件不该算「已暂存」
    if (raw.indexOf('?') >= 0) return 'untracked';        // "??"：新文件，还没 add
    if (raw.charAt(0) && raw.charAt(0) !== ' ') return 'staged';   // X 位有字 = 暂存区有变化
    return 'unstaged';
  }
  // 路径拆两截：目录暗、文件名亮 —— 一长串路径全同色正是「看不出结构」的主因
  function pathBits(p) {
    var s = String(p == null ? '' : p).replace(/\\/g, '/');
    var i = s.lastIndexOf('/');
    return i < 0 ? { dir: '', name: s } : { dir: s.slice(0, i + 1), name: s.slice(i + 1) };
  }
  // 测试代码识别（2026-11-19 宿主：「测试类目录看着像正式方法」）：
  //   目录口径：Maven/Gradle 的 src/test、test/tests、__tests__、e2e 这些约定目录；
  //   文件名口径：Java 的 FooTest/FooTests/FooIT，前端 *.spec.* / *.test.*，Py/Go/Ruby 的 *_test / *_spec。
  //   只用于「加测试标记 + 换色」，不碰任何提交/分组/勾选逻辑（看不出测试不影响能不能提交）。
  function isTestPath(p) {
    var raw = String(p == null ? '' : p).replace(/\\/g, '/');
    var low = raw.toLowerCase();
    if (/(^|\/)(src\/test|test|tests|__tests__|e2e)\//.test(low)) return true;
    var base = raw.slice(raw.lastIndexOf('/') + 1);
    return /(?:Test|Tests|IT)\.(?:java|kt|scala|cs)$/.test(base)
      || /\.(?:spec|test)\.(?:js|jsx|ts|tsx|mjs|cjs|vue)$/i.test(base)
      || /_test\.(?:py|go|rb)$/i.test(base)
      || /_spec\.rb$/i.test(base)
      || /Test\.php$/i.test(base);
  }
  // 「测试」胶囊：颜色只是辅助，识别靠这两个字 —— 与上面 extBadge 同一套思路
  function testTag() {
    var b = el('span', 'g-test', '测试');
    b.title = '测试代码（测试目录 / 测试类），不是正式方法';
    return b;
  }
  function changeSummary(ch) {
    var sum = el('div', 'g-sum');
    var cnt = {};
    ch.forEach(function (c) { var k = stLetter(c.code); cnt[k] = (cnt[k] || 0) + 1; });
    [['M', 'is-mod', '修改'], ['A', 'is-new', '新增'], ['U', 'is-new', '未跟踪'],
      ['D', 'is-del', '删除'], ['R', 'is-ren', '重命名'], ['C', 'is-ren', '复制']].forEach(function (x) {
      if (!cnt[x[0]]) return;
      sum.appendChild(el('span', 'g-chip ' + x[1], x[2] + ' ' + cnt[x[0]]));
    });
    var ds = String((data && data.diffStat) || '');
    var ins = Number((ds.match(/(\d+) insertion/) || [null, 0])[1]);
    var del = Number((ds.match(/(\d+) deletion/) || [null, 0])[1]);
    // 增删行数是整仓口径：只在「全部」里显示，别让单组里的人对不上自己的文件
    if (cfg.active === 'all' && (ins || del)) {
      sum.appendChild(el('span', 'g-chip is-add', '+' + ins));
      sum.appendChild(el('span', 'g-chip is-rm', '−' + del));
    }
    var modeBox = el('span', 'g-openmode');
    modeBox.appendChild(el('span', 'g-openmode-l', '双击看'));
    [['file', '内容', '直接看工作区文件内容（默认）'], ['diff', '改动', '看 git 改动 diff']].forEach(function (x) {
      var b = el('button', 'g-om' + (openMode === x[0] ? ' is-on' : ''), x[1]);
      b.title = x[2];
      b.addEventListener('click', function () { setOpenMode(x[0]); });
      modeBox.appendChild(b);
    });
    sum.appendChild(modeBox);
    return sum;
  }
  // 勾选语义（2026-11-17 宿主：「默认不要选中任何文件」）：picked 只记**手动勾上**的路径，
  //   没记录的路径一律按「不勾」算 —— 新出现的文件、刚刷出来的变更，默认都不进提交。
  function checkedCount() { return checkedFiles().length; }
  function mkCk(checked, disabled) {
    var ck = document.createElement('input');
    ck.type = 'checkbox';
    ck.className = 'g-ck';
    ck.checked = !!checked;
    ck.disabled = !!disabled;
    return ck;
  }
  // 勾选变了就地同步：全选框、组头框、提交区计数（不整块重绘，免得点一下就丢焦点）
  function updateChecks() {
    var vis = visibleChanges();
    var sel = vis.filter(function (c) { return !isSkip(c.path); });
    var n = checkedFiles().length;
    var all = paneChanges.querySelector('.g-chead .g-ck');
    if (all) {
      all.checked = sel.length > 0 && n === sel.length;
      all.indeterminate = n > 0 && n < sel.length;
    }
    var heads = paneChanges.querySelectorAll('.g-cgrph .g-ck');
    for (var i = 0; i < heads.length; i++) {
      var key = heads[i].getAttribute('data-grp');
      var gs = sel.filter(function (c) { return groupKeyOf(c) === key; });
      var gn = gs.filter(function (c) { return picked[c.path] === true; }).length;
      heads[i].checked = gs.length > 0 && gn === gs.length;
      heads[i].indeterminate = gn > 0 && gn < gs.length;
      heads[i].disabled = !gs.length;
    }
    // 行内勾选框也要同步：全选 / 组头只改了 picked，不整块重绘时行上的框会停在旧样子
    //（否则会出现「组头勾上了、下面一排还是空框」，提交时又把它们算进去）
    var rowCks = paneChanges.querySelectorAll('.g-file .g-ck');
    for (var j = 0; j < rowCks.length; j++) {
      var host = rowCks[j].closest ? rowCks[j].closest('.g-file') : null;
      var rp = host ? host.getAttribute('data-path') : null;
      if (rp == null) continue;
      rowCks[j].checked = picked[rp] === true && !isSkip(rp);
    }
    var elN = paneChanges.querySelector('.g-cbox-n');
    if (elN) elN.textContent = '已勾选 ' + n + ' / ' + sel.length;
    var elG = paneChanges.querySelector('.g-cbox-g');
    if (elG) {
      var keys = {}, kc = 0;
      checkedFiles().forEach(function (c) { var k = groupKeyOf(c); if (!keys[k]) { keys[k] = 1; kc++; } });
      elG.textContent = (cfg.active === 'all' && kc > 1) ? ('跨 ' + kc + ' 个变更单') : '';
    }
  }
  function changeRow(c) {
    var skip = skipRule(c.path);
    var isTest = isTestPath(c.path);
    var row = el('div', 'g-file is-in-group ' + codeCls(c.code) + (isTest ? ' is-test' : '') + (skip ? ' is-skip' : ''));
    row.setAttribute('data-path', c.path);          // 行内勾选框按路径回填状态用（updateChecks）
    var ck = mkCk(!skip && picked[c.path] === true, !!skip);   // 命中「不参与提交」：能看 diff，但不能勾
    ck.addEventListener('click', function (e) { e.stopPropagation(); });
    ck.addEventListener('change', function () { picked[c.path] = ck.checked; updateChecks(); });
    row.appendChild(ck);
    var st = el('span', 'g-st ' + codeCls(c.code), stLetter(c.code));
    st.title = stWord(c.code);
    row.appendChild(st);
    row.appendChild(extBadge(c.path));
    if (isTest) row.appendChild(testTag());
    var pw = el('div', 'g-pathwrap');
    var bits = pathBits(c.path);
    if (bits.dir) pw.appendChild(el('span', 'g-dir', bits.dir));
    pw.appendChild(el('span', 'g-fname', bits.name));
    row.appendChild(pw);
    if (skip) {
      var b1 = el('span', 'g-cl is-skip', '⊘ 不提交');
      b1.title = '命中「不参与提交」规则：' + skip + '\n点这里打开规则管理（删掉这条就恢复）';
      b1.addEventListener('click', function (e) { e.stopPropagation(); openSkipManager(); });
      row.appendChild(b1);
    }
    row.title = c.path + (isTest ? '（测试代码）' : '') + (skip ? '（已设为不参与提交）' : '')
      + '（单击选中；双击看' + (openMode === 'diff' ? '改动 diff' : '文件内容')
      + '；勾选框决定是否提交；拖到组头可归组）';
    // 单击只选中：双击要等两次 click 都发完才触发，如果 click 里直接开 diff，双击会先闪一次变化视图
    row.addEventListener('click', function () {
      Array.prototype.forEach.call(paneChanges.querySelectorAll('.g-file.is-sel'), function (x) { x.classList.remove('is-sel'); });
      row.classList.add('is-sel');
    });
    // 双击按当前模式打开：默认直接看工作区文件内容；切到改动模式才是原来的 diff
    row.addEventListener('dblclick', function (e) {
      if (e.target && e.target.closest && e.target.closest('input, .g-cl')) return;   // 双击勾选框 / ⊘ 徽标不算打开文件
      openChange(c, row);
    });
    row.addEventListener('contextmenu', function (e) { e.preventDefault(); e.stopPropagation(); openFileMenu(c, e.clientX, e.clientY); });
    row.draggable = true;
    row.addEventListener('dragstart', function (e) {
      draggingPath = c.path;
      row.classList.add('is-drag');
      try { e.dataTransfer.setData('text/plain', c.path); e.dataTransfer.effectAllowed = 'move'; } catch (err) { wbWarn(err); }
    });
    row.addEventListener('dragend', function () { draggingPath = ''; row.classList.remove('is-drag'); });
    return row;
  }
  // 组折叠：用户点过就按用户的来；没点过时，空组折叠、有文件的组展开
  function toggleGroup(g, arrow, body) {
    var v = !isCollapsed(g);
    collapsed[g.key] = v;
    body.style.display = v ? 'none' : '';
    arrow.textContent = v ? '▸' : '▾';
  }
  // 把文件拖到组头 / 组体上 = 归进这个变更单（「未归组」= 从变更单里移出）
  function bindDrop(zone, g) {
    zone.addEventListener('dragover', function (e) {
      if (!draggingPath) return;
      e.preventDefault();
      try { e.dataTransfer.dropEffect = 'move'; } catch (err) { wbWarn(err); }
      zone.classList.add('is-drop');
    });
    zone.addEventListener('dragleave', function (e) {
      if (zone.contains(e.relatedTarget)) return;
      zone.classList.remove('is-drop');
    });
    zone.addEventListener('drop', function (e) {
      if (!draggingPath) return;
      e.preventDefault();
      zone.classList.remove('is-drop');
      var p = draggingPath;
      draggingPath = '';
      var target = g.list ? g.list.id : 'default';
      if (groupKeyOf({ path: p }) === target) return;
      collapsed[g.key] = false;                  // 落点组展开，让人看见文件进去了
      movePaths([p], target);
      tip('已移动到「' + (g.list ? g.name : '未归组') + '」');
    });
  }
  // 组头「提交」：切到这一组 + 跳到提交框；不是立刻提交，仍然要先勾文件
  function commitScope(g) {
    setActive(g.key);
    setTimeout(function () {
      var ta = paneChanges.querySelector('.g-msginput');
      if (ta) { try { ta.focus(); } catch (e) { wbWarn(e); } }
    }, 0);
  }
  function groupBlock(g) {
    var box = el('div', 'g-cgrp');
    var head = el('div', 'g-cgrph');
    head.setAttribute('data-grp', g.key);
    var selectable = g.files.filter(function (c) { return !isSkip(c.path); });
    var allCk = mkCk(selectable.length > 0 && selectable.every(function (c) { return picked[c.path] === true; }), !selectable.length);
    allCk.setAttribute('data-grp', g.key);
    allCk.title = '勾上 / 取消这一组里所有可提交的文件';
    allCk.addEventListener('click', function (e) { e.stopPropagation(); });
    allCk.addEventListener('change', function () {
      g.files.forEach(function (c) { if (!isSkip(c.path)) picked[c.path] = allCk.checked; });
      updateChecks();
    });
    head.appendChild(allCk);
    var arrow = el('span', 'g-cgrp-arrow', isCollapsed(g) ? '▸' : '▾');
    var name = el('span', 'g-cgrp-name', g.name);
    name.title = '点名字折叠 / 展开这一组';
    head.appendChild(arrow); head.appendChild(name);
    head.appendChild(el('span', 'g-grp-n', String(g.files.length)));
    var act = el('div', 'g-cgrp-act');
    if (g.files.length) {
      var bGo = el('button', 'g-mini', '提交');
      bGo.title = '切到这一组并跳到提交框（还要先勾文件）';
      bGo.addEventListener('click', function (e) { e.stopPropagation(); commitScope(g); });
      act.appendChild(bGo);
    }
    var bMore = el('button', 'g-mini', '⋯');
    bMore.title = '更多：提交本组 / 重命名 / 移动本组 / 删除';
    bMore.addEventListener('click', function (e) { e.stopPropagation(); openGroupMenu(g, bMore); });
    act.appendChild(bMore);
    head.appendChild(act);
    head.title = g.list
      ? ('变更单「' + g.name + '」：把文件拖到组头上就归进来')
      : '未归组的改动：把文件拖到这里 = 从变更单移出';

    var body = el('div', 'g-cgrp-b');
    body.style.display = isCollapsed(g) ? 'none' : '';
    arrow.addEventListener('click', function (e) { e.stopPropagation(); toggleGroup(g, arrow, body); });
    name.addEventListener('click', function (e) { e.stopPropagation(); toggleGroup(g, arrow, body); });

    if (!g.files.length) {
      body.appendChild(el('div', 'g-cgrp-empty', g.list
        ? '这个变更单还是空的：把文件拖到组名上，或右键文件 →「移动到变更单…」'
        : '没有未归组的改动'));
    } else {
      var buckets = { staged: [], unstaged: [], untracked: [] };
      g.files.forEach(function (c) { buckets[stageGroup(c.code)].push(c); });
      var multi = ['staged', 'unstaged', 'untracked'].filter(function (k) { return buckets[k].length; }).length > 1;
      [['staged', '已暂存', 'is-mod', '已 git add：这部分会原样进这次提交'],
        ['unstaged', '未暂存', 'is-warn', '还没 git add（提交时面板会按勾选的路径补 add）'],
        ['untracked', '未跟踪', 'is-new', '新文件，还没进版本库']].forEach(function (x) {
        if (!buckets[x[0]].length) return;
        if (multi) {                        // 只有一种状态时不加小标题，少一层噪音
          var sh = el('div', 'g-subh');
          sh.appendChild(el('span', 'g-grp-dot ' + x[2]));
          sh.appendChild(el('span', '', x[1] + ' ' + buckets[x[0]].length));
          sh.title = x[3];
          body.appendChild(sh);
        }
        buckets[x[0]].forEach(function (c) { body.appendChild(changeRow(c)); });
      });
    }
    box.appendChild(head); box.appendChild(body);
    bindDrop(head, g);
    bindDrop(body, g);
    return box;
  }
  // 顶部一行：变更单切换 + 新建 + 不参与提交（都在「变更」页签里，不再塞进工具栏）
  function scopeBar() {
    var bar = el('div', 'g-cbar');
    bar.appendChild(el('span', 'g-cbar-t', '变更单'));
    scopeBtn = el('button', 'g-cbar-dd', listName(cfg.active) + ' ▾');
    scopeBtn.title = '切换变更单（只影响「变更」页签显示与提交范围）';
    scopeBtn.addEventListener('click', function (e) { e.stopPropagation(); openScopePop(); });
    bar.appendChild(scopeBtn);
    var add = el('button', 'g-cbar-btn', '＋ 新建');
    add.title = '新建变更单（给一组文件起个名字）';
    add.addEventListener('click', function () { openListManager(true); });
    bar.appendChild(add);
    var skip = el('button', 'g-cbar-btn g-cbar-skip' + (cfg.exclude.length ? ' is-on' : ''), '⊘ 不提交 ' + cfg.exclude.length);
    skip.title = '不参与提交的区域：' + cfg.exclude.length + ' 条规则（点击管理）';
    skip.addEventListener('click', function () { openSkipManager(); });
    bar.appendChild(skip);
    if (cfg.active !== 'all') {
      var back = el('span', 'g-cbar-back', '查看全部');
      back.title = '回到所有变更';
      back.addEventListener('click', function () { setActive('all'); });
      bar.appendChild(back);
    }
    return bar;
  }
  function emptyScope() {
    var box = el('div', 'g-empty');
    box.appendChild(el('div', '', cfg.active === 'all'
      ? '工作区干净 —— 没有未提交的改动'
      : ('「' + listName(cfg.active) + '」里没有改动。')));
    var acts = el('div', 'g-empty-acts');
    if (cfg.active !== 'all') {
      var b1 = el('button', 'g-btn', '查看全部');
      b1.addEventListener('click', function () { setActive('all'); });
      acts.appendChild(b1);
    }
    var l = findList(cfg.active);
    if (l) {
      var b2 = el('button', 'g-btn', '删除这个变更单');
      b2.addEventListener('click', function () {
        confirmModal('删除变更单「' + l.name + '」', '只删分组，不动工作区文件；里面的文件会回到「未归组」。', '删除', function () { delList(l.id); });
      });
      acts.appendChild(b2);
    }
    if (acts.childNodes.length) box.appendChild(acts);
    return box;
  }
  function commitBox(ch, canSel) {
    // 合并没收尾时不给提交：半截合并提交上去会把现场搞乱，先完成 / 放弃合并（一次只做一件事）
    if (data && data.merge && data.merge.active) {
      var mbox = el('div', 'g-commitbox');
      var mh = el('div', 'g-cbox-h');
      mh.appendChild(el('span', 'g-cbox-t', '合并未完成'));
      mbox.appendChild(mh);
      mbox.appendChild(el('div', 'g-cgrp-empty', '先在上面的冲突卡里处理完（' + ((data.merge.kind === 'local') ? '完成 / 放弃更新' : '完成合并 / 放弃合并') + '），再回到这里提交。'));
      return mbox;
    }
    var box = el('div', 'g-commitbox');
    var cbh = el('div', 'g-cbox-h');
    cbh.appendChild(el('span', 'g-cbox-t', '提交' + (cfg.active !== 'all' ? ' · ' + listName(cfg.active) : '')));
    cbh.appendChild(el('span', 'g-cbox-g', ''));
    cbh.appendChild(el('span', 'g-cbox-n', '已勾选 ' + checkedCount() + ' / ' + canSel.length));
    box.appendChild(cbh);
    var ta = document.createElement('textarea');
    ta.className = 'g-msginput';
    ta.placeholder = '提交信息（这个变更单专用，切组会自动换；格式自由，不校验）';
    ta.rows = 3;
    ta.value = draftMsg;
    // 草稿按组存：打字 1.5 秒后落盘，切组 / 提交 / 关面板都不会把话丢在输入框里
    ta.addEventListener('input', function () {
      draftMsg = ta.value;
      if (draftTimer) clearTimeout(draftTimer);
      draftTimer = setTimeout(function () { stashDraft(); saveCfg(); }, 1500);
    });
    ta.addEventListener('change', function () { stashDraft(); saveCfg(); });
    box.appendChild(ta);

    var acts = el('div', 'g-acts');
    var left = el('div', 'g-acts-l');
    var am = document.createElement('input');
    am.type = 'checkbox';
    am.className = 'g-ck';
    am.checked = amendOn;
    am.addEventListener('change', function () { amendOn = am.checked; });
    left.appendChild(am);
    left.appendChild(el('span', 'g-acts-t', 'Amend'));
    acts.appendChild(left);

    var bCommit = el('button', 'g-btn', 'Commit');
    var bPush = el('button', 'g-btn g-primary', 'Commit and Push');
    bCommit.addEventListener('click', function () { doCommit(false); });
    bPush.addEventListener('click', function () { doCommit(true); });
    acts.appendChild(bCommit);
    acts.appendChild(bPush);
    box.appendChild(acts);
    // 提交中只切这两颗按钮的态；列表 / 输入框原样留着（paintCommitBusy 旁有为什么）
    commitUI = { commit: bCommit, push: bPush };
    paintCommitBusy();
    return box;
  }
  function renderChanges(resetTop) {
    var st = chScroll.scrollTop;
    commitUI = null;                       // 重建后旧按钮作废；commitBox 会重新挂新的
    chScroll.innerHTML = '';
    chDock.innerHTML = '';
    // 0) 冲突卡放最上面（在变更单栏之前）：合并现场是仓库级状态，不能被「当前变更单」筛掉；
    //    工作区干净时也要看得见，否则冲突只能靠命令行收。
    var cfBox = conflictBox();
    if (cfBox) chScroll.appendChild(cfBox);
    chScroll.appendChild(scopeBar());
    var ch = visibleChanges();
    var canSel = ch.filter(function (c) { return !isSkip(c.path); });
    if (!ch.length) {
      // 合并现场的文件被上面那张卡接管了：这里不能再报「工作区干净」，否则用户以为没事了
      chScroll.appendChild((data && data.merge && data.merge.active)
        ? el('div', 'g-empty', ((data.merge.files || []).length
          ? '冲突文件都在上面的冲突卡里：逐个处理完，点「' + (data.merge.kind === 'local' ? '完成' : '完成合并') + '」收尾'
          : '冲突都已标记解决：点上面的冲突卡「' + (data.merge.kind === 'local' ? '完成' : '完成合并') + '」收尾（本地改动留在工作区）'))
        : emptyScope());
      chScroll.scrollTop = resetTop ? 0 : st;
      return;
    }

    // 1) 摘要：一眼看出这次改动的规模（只在「全部」里显示仓库级增删，避免和单组对不上）
    chScroll.appendChild(changeSummary(ch));

    // 2) 全选（只算「可提交」的行：命中不参与提交的禁选）
    var head = el('div', 'g-chead');
    var ckAll = mkCk(canSel.length > 0 && canSel.every(function (c) { return picked[c.path] === true; }), !canSel.length);
    ckAll.addEventListener('change', function () {
      ch.forEach(function (c) { if (!isSkip(c.path)) picked[c.path] = ckAll.checked; });
      updateChecks();
    });
    head.appendChild(ckAll);
    var allT = el('span', 'g-chead-t', '全选 · ' + canSel.length + ' 个可提交文件' + (ch.length > canSel.length ? '（⊘ 跳过 ' + (ch.length - canSel.length) + '）' : ''));
    allT.title = '默认一个都不勾：勾哪些就提交哪些；⊘ 的行被「不参与提交」规则挡住，提交时一定不含它们';
    head.appendChild(allT);
    chScroll.appendChild(head);

    // 3) 变更单分组：每个组头都能折叠 / 全选 / 提交 / 拖动落点
    buildGroups(ch).forEach(function (g) { chScroll.appendChild(groupBlock(g)); });

    // 4) 提交区：挂在页签下半的固定盒子里，永远贴面板底，不给文件列表把它顶到半空
    chDock.appendChild(commitBox(ch, canSel));
    updateChecks();
    chScroll.scrollTop = resetTop ? 0 : st;
  }

  // 提交中 / 结束只改提交框那两颗按钮，**不重建**变更列表。
  //   以前 doCommit 一进来就 renderChanges()：chScroll / chDock 整个清空重建，提交成功后 load()
  //   又先清屏写「读取中…」再等 IPC ⇒ 两次整块重画，宿主看到的就是
  //   「点提交闪一下、列表又冒出来」（2026-11-27 反馈）。
  //   现在列表一直留在屏幕上：提交中按钮变灰禁用 + 文案「提交中…」，成功后静默重读（load({silent})）原地替换。
  function paintCommitBusy() {
    if (!commitUI) return;
    var on = !!committing;
    [[commitUI.commit, 'Commit'], [commitUI.push, 'Commit and Push']].forEach(function (p) {
      var b = p[0];
      if (!b) return;
      b.classList.toggle('g-busy', on);
      b.disabled = on;
      b.textContent = on ? '提交中…' : p[1];
    });
    if (commitUI.commit) {
      commitUI.commit.title = on ? '正在提交，别重复点（跑完会自动切到历史并提示）' : '';
      commitUI.push.title = on ? '正在提交并推送，别重复点' : '';
    }
  }

  async function doCommit(push) {
    var a = api();
    if (!a || !a.commit) { msg('这次启动的界面还没有提交能力 ⇒ 重启一次工作台'); return; }
    if (committing) return;
    if (data && data.merge && data.merge.active) {
      tip(data.merge.kind === 'local' ? '先在上面的冲突卡里点「完成」或「放弃更新」，再提交' : '先完成或放弃合并，再提交', true);
      return;
    }
    // 提交范围 = 当前变更单里**手动勾上**且没被「不参与提交」规则挡住的文件（缺一层都不提交）
    var files = checkedFiles().map(function (c) { return c.path; });
    if (!files.length) { msg('先勾选要提交的文件（⊘ 标记的不参与提交）'); return; }
    var message = String(draftMsg || '').trim();
    if (!message && !amendOn) { msg('提交信息不能为空（或用 Amend 复用上一条）'); return; }
    committing = true;
    paintCommitBusy();                  // 只把两颗按钮变「提交中…」，列表留在屏幕上（不闪）
    var res = null;
    try { res = await a.commit(repo, files, message, { amend: amendOn, push: push }); } catch (e) { res = { ok: false, err: String((e && e.message) || e) }; }
    committing = false;
    if (!res || !res.ok) {
      paintCommitBusy();                // 失败也原地还原按钮，不重画列表
      msg('✗ ' + ((res && res.err) || '提交失败'));
      return;
    }
    clearDraft();
    picked = {};
    amendOn = false;
    pullConflict = null;                // 预检清单可能已被这次提交消掉；下次更新重新预检，别留过期文件
    // 提交掉的路径从变更单里摘掉（它们已经不是「改动」了）；剩下的归组关系留着
    cfg.lists.forEach(function (l) { l.files = l.files.filter(function (p) { return files.indexOf(p) < 0; }); });
    saveCfg();
    // 静默重读（不写「读取中…」、不清空旧列表）：数据回来在同一个 tick 原地替换，
    //   然后才切历史页 —— 全程没有空白帧（2026-11-27 修「点提交闪一下再重新出现」）。
    await load({ silent: true });
    setTab('log');
    msg(push ? (res.pushed ? '已提交并推送' : '已提交，推送失败：' + res.pushErr) : '已提交');
  }

  /* ---------- 历史 ---------- */
  function renderLog() {
    paneLog.innerHTML = '';
    var sp = el('div', 'g-split');
    var left = el('div', 'g-loglist');
    var right = el('div', 'g-detail');
    sp.appendChild(left); sp.appendChild(right);
    paneLog.appendChild(sp);

    var all = currentCommits();
    var q = String(filter.value || '').trim().toLowerCase();
    var rows = all.filter(function (c) {
      if (!q) return true;
      return (c.subject || '').toLowerCase().indexOf(q) >= 0 || (c.author || '').toLowerCase().indexOf(q) >= 0 || (c.hash || '').indexOf(q) >= 0;
    });
    if (!rows.length) { left.appendChild(el('div', 'g-empty', q ? '没有匹配「' + q + '」的提交' : '还没有提交')); return; }
    var curRev = (data && (data.current || data.branch)) || '';
    var viewTag = (viewRev && viewRev !== curRev) ? ' · 查看 ' + viewRev : '';
    left.appendChild(el('div', 'g-loghead', rows.length + ' 条' + (q ? '（已过滤）' : '') + viewTag));
    // 合并没收尾时，历史页也给一条常驻入口（不能只靠「变更」页那张卡，用户可能正停在历史页）
    if (data && data.merge && data.merge.active) {
      var mk2 = (data.merge.kind === 'local') ? '本地改动与拉取结果冲突' : (data.merge.kind === 'unmerged' ? '冲突未解决' : '合并未完成');
      var mb = el('div', 'g-loghead g-loginc', mk2 + '：' + ((data.merge.files || []).length) + ' 个文件（点这里去「变更」页处理）');
      mb.title = '切到「变更」页，用冲突卡逐个解决';
      mb.addEventListener('click', function () { setTab('changes'); });
      left.appendChild(mb);
    }
    // 历史页也标一句「远程还有几条没拉」：获取 / 更新后数字当场变化，fetch 不再是「看不出发生什么」
    if (data && data.ok && data.behind && data.upstream && !q && (!viewRev || viewRev === curRev)) {
      var inc = el('div', 'g-loghead g-loginc', '远程 ' + data.upstream + ' 还有 ' + data.behind + ' 条没拉下来（点这里更新）');
      inc.title = '点这里执行「更新」：拉取远程新提交（没冲突直接合并）';
      inc.addEventListener('click', function () { doPull('merge'); });
      left.appendChild(inc);
    }
    if (!sel || !rows.some(function (c) { return c.hash === sel; })) sel = rows[0].hash;

    rows.forEach(function (c) {
      var row = el('div', 'g-commit' + (c.hash === sel ? ' is-sel' : ''));
      var graph = el('span', 'g-graph');
      graph.appendChild(el('i', 'g-dot' + ((c.parents || '').split(' ').length > 1 ? ' is-merge' : '')));
      row.appendChild(graph);
      var info = el('div', 'g-cinfo');
      info.appendChild(el('div', 'g-subj', c.subject || '(无摘要)'));
      var meta = el('div', 'g-cmeta');
      meta.appendChild(el('span', 'g-author', c.author || ''));
      meta.appendChild(el('span', 'g-sep', '·'));
      meta.appendChild(el('span', 'g-when', c.date || ''));
      meta.appendChild(el('span', 'g-hash', c.hash || ''));
      info.appendChild(meta);
      row.appendChild(info);
      row.addEventListener('click', function () { sel = c.hash; renderLog(); loadDetail(c.hash); });
      row.addEventListener('contextmenu', function (e) { e.preventDefault(); e.stopPropagation(); openMenu(c, e.clientX, e.clientY); });
      left.appendChild(row);
    });
    renderDetail(right);
    if (!detail || detail.hash !== sel) loadDetail(sel);
  }

  function renderDetail(host) {
    host.innerHTML = '';
    var c = ((data && data.commits) || []).filter(function (x) { return x.hash === sel; })[0];
    if (!c) { host.appendChild(el('div', 'g-empty', '选一条提交看详情')); return; }
    if (detailSelHash !== c.hash) { detailSel = ''; detailSelHash = c.hash; }   // 换提交清掉旧文件选中
    var head = el('div', 'g-dhead');
    head.appendChild(el('div', 'g-dsubj', c.subject || ''));
    var meta = el('div', 'g-dmeta');
    meta.appendChild(el('span', '', (c.author || '') + ' · ' + (c.date || '')));
    meta.appendChild(el('span', 'g-hash', c.hash || ''));
    head.appendChild(meta);
    host.appendChild(head);
    var files = el('div', 'g-dfiles');
    if (!detail || detail.hash !== c.hash) files.appendChild(el('div', 'g-empty', '读取中…'));
    else if (!detail.ok) files.appendChild(el('div', 'g-empty', '✗ ' + (detail.err || '读不到这次提交')));
    else if (!detail.files.length) files.appendChild(el('div', 'g-empty', '这次提交没有文件变更（合并提交？）'));
    else {
      renderDetailFiles(files, detail.files, c);
      var foot = el('div', 'g-foot');
      foot.appendChild(el('span', '', detail.files.length + ' 个文件'));
      // 有目录节点才给「展开全部 / 收起全部」切换（根目录平铺文件时没有可切的东西）
      if (files.querySelector('.g-treedir')) {
        var tg = el('button', 'g-mini', '展开全部');
        tg.style.marginLeft = '12px';
        tg.addEventListener('click', function () {
          var anyCollapsed = false;
          Array.prototype.forEach.call(files.querySelectorAll('.g-treedir'), function (r) {
            var kids = r.parentNode && r.parentNode.children && r.parentNode.children[1];
            if (kids && kids.hidden) anyCollapsed = true;
          });
          if (anyCollapsed) detailTreeExpandAll(files);
          else detailTreeCollapseAll(files);
          tg.textContent = anyCollapsed ? '收起全部' : '展开全部';
        });
        foot.appendChild(tg);
      }
      files.appendChild(foot);
    }
    host.appendChild(files);
  }

  // 历史详情文件 → 目录树（2026-11-26 宿主：「历史提交文件按目录树显示，别一大堆平铺」）。
  //   目录节点默认收起、第一次展开才渲染子项；文件叶子行保留状态字母 / 类型徽标 / 测试标记。
  //   单链目录压缩成一段路径（backend/mlw-project-main/src/main/），避免深路径点七八层才看到文件。
  function buildDetailTree(files) {
    var root = { dirs: {}, files: [] };
    files.forEach(function (f) {
      var parts = String(f.path || '').replace(/\\/g, '/').split('/').filter(function (s) { return s !== ''; });
      var node = root;
      for (var i = 0; i < parts.length - 1; i++) {
        var d = parts[i];
        if (!node.dirs[d]) node.dirs[d] = { name: d, dirs: {}, files: [] };
        node = node.dirs[d];
      }
      node.files.push(f);
    });
    compressDetailTree(root);
    return root;
  }
  function detailDirNames(dirs) {
    return Object.keys(dirs).sort(function (a, b) {
      return String(a).localeCompare(String(b), 'zh-Hans-CN', { numeric: true, sensitivity: 'base' });
    });
  }
  function detailSortedFiles(list) {
    return list.slice().sort(function (a, b) {
      var na = String((a && a.path) || '').replace(/\\/g, '/').split('/').pop();
      var nb = String((b && b.path) || '').replace(/\\/g, '/').split('/').pop();
      return na.localeCompare(nb, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' });
    });
  }
  function detailTreeCount(node) {
    var n = node.files.length;
    detailDirNames(node.dirs).forEach(function (d) { n += detailTreeCount(node.dirs[d]); });
    return n;
  }
  // 后序压缩：某目录自己没有文件、且只有一个子目录时，把子目录并进来（名字拼成 a/b）。
  function compressDetailTree(node) {
    detailDirNames(node.dirs).forEach(function (d) { compressDetailTree(node.dirs[d]); });
    while (node.files.length === 0) {
      var keys = detailDirNames(node.dirs);
      if (keys.length !== 1) break;
      var only = node.dirs[keys[0]];
      node.name = node.name ? (node.name + '/' + only.name) : only.name;
      node.dirs = only.dirs;
      node.files = only.files;
    }
  }
  function renderDetailFiles(host, files, c) {
    var root = buildDetailTree(files);
    function dir(node, name, depth) {
      var item = el('div', 'g-tree-item');
      var row = el('div', 'g-treedir');
      row.style.paddingLeft = (7 + depth * 14) + 'px';
      var arrow = el('span', 'g-tree-arrow', '▸');
      row.appendChild(arrow);
      row.appendChild(el('span', 'g-treedir-name', name + '/'));
      row.appendChild(el('span', 'g-treedir-count', String(detailTreeCount(node))));
      row.title = name + '/\n单击展开 / 收起';
      var kids = el('div', 'g-tree-kids');
      kids.hidden = true;
      item.appendChild(row); item.appendChild(kids);
      row.addEventListener('click', function (e) {
        e.stopPropagation();
        var willOpen = kids.hidden;
        if (willOpen && !kids.childNodes.length) {
          detailDirNames(node.dirs).forEach(function (d) { kids.appendChild(dir(node.dirs[d], d, depth + 1)); });
          detailSortedFiles(node.files).forEach(function (f) { kids.appendChild(leaf(f, depth + 1)); });
        }
        kids.hidden = !willOpen;
        item.classList.toggle('open', willOpen);
        arrow.textContent = willOpen ? '▾' : '▸';
      });
      return item;
    }
    function leaf(f, depth) {
      var isTest = isTestPath(f.path);
      var isSel = (detailSelHash === c.hash && detailSel === f.path);
      var row = el('div', 'g-file g-dfile g-tree-leaf' + (isTest ? ' is-test' : '') + (isSel ? ' is-sel' : ''));
      row.style.paddingLeft = (7 + depth * 14 + 16) + 'px';
      var st = el('span', 'g-st ' + codeCls(f.code), stLetter(f.code));
      st.title = stWord(f.code);
      row.appendChild(st);
      row.appendChild(extBadge(f.path));
      if (isTest) row.appendChild(testTag());
      var pw = el('div', 'g-pathwrap');
      pw.appendChild(el('span', 'g-fname', pathBits(f.path).name));
      row.appendChild(pw);
      row.title = f.path + (isTest ? '（测试代码）' : '') + '\n（单击选中；双击看这次提交的改动；F4 定位到文件并看内容；右键可定位到文件目录）';
      row.addEventListener('click', function (e) {
        e.stopPropagation();
        detailSel = f.path;
        detailSelHash = c.hash;
        Array.prototype.forEach.call(host.querySelectorAll('.g-file.is-sel'), function (x) { x.classList.remove('is-sel'); });
        row.classList.add('is-sel');
      });
      row.addEventListener('dblclick', function (e) { e.stopPropagation(); openCommitFile(c.hash, f.path, row); });
      row.addEventListener('contextmenu', function (e) { e.preventDefault(); e.stopPropagation(); openDetailFileMenu(f, c.hash, e.clientX, e.clientY); });
      return row;
    }
    detailDirNames(root.dirs).forEach(function (d) { host.appendChild(dir(root.dirs[d], d, 0)); });
    detailSortedFiles(root.files).forEach(function (f) { host.appendChild(leaf(f, 0)); });
  }
  // 「展开全部」：逐层点开还收着的目录（点开会同步补子节点，所以循环到没有新变化为止）。
  function detailTreeExpandAll(host) {
    var guard = 0, again = true;
    while (again && guard++ < 200) {
      again = false;
      Array.prototype.forEach.call(host.querySelectorAll('.g-treedir'), function (row) {
        var item = row.parentNode;
        var kids = item && item.children && item.children[1];
        if (kids && kids.hidden) { row.click(); again = true; }
      });
    }
  }
  function detailTreeCollapseAll(host) {
    Array.prototype.forEach.call(host.querySelectorAll('.g-tree-item'), function (item) {
      var row = item.children[0], kids = item.children[1];
      if (kids && !kids.hidden) {
        kids.hidden = true;
        item.classList.remove('open');
        var arrow = row.querySelector('.g-tree-arrow');
        if (arrow) arrow.textContent = '▸';
      }
    });
  }

  async function loadDetail(hash) {
    var a = api();
    if (!a || !a.show) return;
    detail = { hash: hash, ok: false, err: '', files: [] };
    var r = null;
    try { r = await a.show(repo, hash); } catch (e) { r = { ok: false, err: String((e && e.message) || e) }; }
    if (dead || hash !== sel) return;
    detail = { hash: hash, ok: !!(r && r.ok), err: (r && r.err) || '', files: (r && r.files) || [] };
    if (tab === 'log') renderLog();
  }

  /* ---------- 动作 ---------- */
  // diff 该送哪儿：预览面板（renderers.view 注册在 window.__kunViews[面板id]），**不是文件面板**。
  //   以前送的是 window.__kunFiles['cd-files'].open()，可 diff 是 %TEMP% 里的临时 .txt，
  //   文件面板只认自己树里的路径 ⇒ 一定弹「找不到路径」。预览面板按路径取内容，临时文件照样能看。
  // 2026-11-19 宿主反馈「右键 → 看改动 diff，点了没反应」：这条链路原来有三处只当没看见 ——
  //   ① 按 viewPanel 名取实例，取到的可能是**已销毁**的（面板重建后登记项换了人，旧引用还在）⇒ show() 石沉大海；
  //   ② 取不到只发一句面板内的 msg：11.5px、6 秒就没、还在 3 列宽的小面板顶上，用户根本不知道点没点上；
  //   ③ 送过去之后没人校验"预览面板到底接没接住"。
  //   ⇒ 现在三处都补：挑活着的（且优先看得见的）预览面板、失败原因原样说清、送完 500ms 回读一次。
  // 面板在不在网格里看得见：true = 在且可见，false = 收起了/不在当前页签，undefined = 网格里找不到（不判断）
  function viewPanelInGrid(pid) {
    if (!pid) return undefined;
    var el = null;
    try { el = document.querySelector('.panel[data-panel-id="' + String(pid).replace(/["\\]/g, '\\$&') + '"]'); } catch (e) { return undefined; }
    if (!el) return undefined;
    try { if (el.getClientRects && !el.getClientRects().length) return false; } catch (e) { return undefined; }
    return true;
  }
  function viewApiAlive(v) {
    if (!v || typeof v.show !== 'function') return false;
    return !(typeof v.alive === 'function' && !v.alive());
  }
  // 挑一个真能接住内容的预览面板：
  //   1) 场景 json 配的 viewPanel（优先，必须是活着的实例）
  //   2) 其余登记项里"网格里看得见"的（防止场景改过名字 / 面板没登记到想找的那个 id）
  //   3) 都看不见就退回任意活着的（内容至少进去了，展开面板还能看到；接没接住由外面回读）
  function pickViewApi() {
    var want = String((meta && meta.viewPanel) || '');
    var m = (window.__kunViews || {});
    if (want && viewApiAlive(m[want])) return m[want];
    var keys = Object.keys(m);
    var seen = keys.filter(function (k) { return viewApiAlive(m[k]) && viewPanelInGrid(k) === true; });
    if (seen.length) return m[seen[0]];
    var live = keys.filter(function (k) { return viewApiAlive(m[k]); });
    return live.length ? m[live[0]] : null;
  }
  // 返回 { ok, err, vp }：失败原因要能原样说给用户听（只给 bool 的话外层只能发一句笼统提示）
  function previewTo(path, title, kind, noRemember, payload) {
    var VP = null;
    try { VP = pickViewApi(); } catch (e) { VP = null; }
    if (!VP) return { ok: false, err: '这块场景没有活着的预览面板（场景 json 的 viewPanel 没配上，或面板已被销毁）' };
    try {
      // show() 是 async：它 reject 时没人接就只剩控制台一行红字，用户看到的就是"点了没反应"
      var r = VP.show({
        path: path, title: String(title || ''), kind: kind || undefined,
        noRemember: noRemember === undefined ? true : !!noRemember,
        payload: payload || null
      });
      if (r && typeof r.then === 'function') r.then(null, function (e) { tip('预览面板打开失败：' + ((e && e.message) || e), true); });
      return { ok: true, vp: VP };
    } catch (e) {
      return { ok: false, err: String((e && e.message) || e) };
    }
  }
  // 送完回读一次：预览面板当前显示的就是这份 diff 吗？不是 ⇒ 明说（这块面板的全部反馈都在右边预览里）
  function verifyDiffShown(vp, path, kinds) {
    try {
      if (!vp || typeof vp.current !== 'function') return;
      var cur = vp.current() || {};
      var want = kinds || ['diff'];
      var same = want.indexOf(cur.kind) >= 0 && String(cur.path || '') === String(path || '');
      if (same) {
        // 接住了但面板被收起/不在当前页签：也提示一句，否则用户还是"看不见"
        if (viewPanelInGrid(vp.pid) === false) tip('diff 已经送到预览面板，但它现在是收起/不在当前页签 —— 切到「预览」就能看到', false, 6000);
        return;
      }
      tip('diff 已生成，但预览面板没显示这份（当前：' + (cur.title || cur.kind || '空')
        + '）。文件在：' + path + ' —— 预览面板被挡住时，切到「预览」再点一次右键即可', true, 12000);
    } catch (e) { wbWarn(e, 'git.diffVerify'); }
  }

  // 双击变更文件：两种查看方式（宿主 2026-11-17 原话「要可选择两种方式查看，而不是默认预览变化视图，默认为直接查看文件」）
  //   'file' 默认 = 工作区文件内容；'diff' = 现有改动视图。摘要行右侧两个小按钮二选一，右键菜单也能单次指定。
  function setOpenMode(mode) {
    if (mode !== 'diff') mode = 'file';
    if (openMode === mode) return;
    openMode = mode;
    try { localStorage.setItem('app.git.openMode', openMode); } catch (e) { wbWarn(e); }
    tip('双击变更文件：' + (openMode === 'file' ? '直接看文件内容' : '看改动 diff'));
    if (data && data.ok) renderChanges();
  }
  // 仓库相对路径 → 本机绝对路径（git 面板只跑 Windows 壳；斜杠统一成反斜杠）
  function repoFull(rel) {
    var root = String(repo || '').replace(/[\\/]+/g, '\\').replace(/\\+$/, '');
    var p = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\//g, '\\');
    return root + '\\' + p;
  }
  // 删除工作区里的一个文件（2026-12-01）：进系统回收站，可从回收站恢复。
  //   为什么不 git rm：git rm 直接把暂存区也删了、且不可撤销；这里只动磁盘，
  //   删完文件以「删除 D」出现在变更列表，要不要暂存 / 提交由用户在提交区自己决定。
  function deleteRepoFile(rel) {
    var full = repoFull(rel);
    var ask = (typeof window.__wbConfirm === 'function')
      ? window.__wbConfirm({
        kind: 'warn', icon: 'trash', title: '删除文件',
        message: rel + '\n' + full + '\n\n会移到系统回收站，可以从回收站恢复；不会直接永久删除。',
        points: ['删完会以「删除」出现在变更列表，下次提交才真正从仓库里消失'],
        okText: '移到回收站', cancelText: '取消'
      })
      : Promise.resolve(window.confirm('删除文件？\n' + rel + '\n\n会移到系统回收站（可恢复）。'));
    Promise.resolve(ask).then(function (yes) {
      if (!yes) return;
      var A = window.app && window.app.app;
      if (!A || !A.trashPath) { tip('这次启动的界面还没有删除能力 ⇒ 重启一次工作台', true); return; }
      Promise.resolve(A.trashPath(full)).then(function (r) {
        if (!r || r.ok === false) { tip('删除失败：' + ((r && r.err) || '未知原因'), true, 8000); return; }
        tip('已移到回收站：' + rel + '（会作为删除出现在变更列表）', false, 5000);
        load();
      }).catch(function (e) { tip('删除失败：' + String((e && e.message) || e), true, 8000); });
    });
  }
  // 「定位到文件目录」：资源管理器里打开文件所在目录并选中该文件（单文件右键菜单用）。
  //   文件已不存在（历史提交里已删除 / 工作区已删）时，退回打开它所在的目录，而不是报「路径不存在」。
  function revealRepoFile(rel) {
    var A = window.app && window.app.app;
    if (!A || !A.revealPath) { tip('这次启动的界面还没有定位能力 ⇒ 重启一次工作台', true); return; }
    var full = repoFull(rel);
    Promise.resolve(A.revealPath(full)).then(function (r) {
      if (r && r.ok === false) {
        var dir = full.replace(/\\[^\\]*$/, '');
        if (!dir) { tip('定位失败：' + (r.err || ''), true); return; }
        Promise.resolve(A.revealPath(dir)).then(function (r2) {
          if (r2 && r2.ok === false) tip('定位失败：' + (r2.err || ''), true);
        }).catch(function (e) { tip('定位失败：' + String((e && e.message) || e), true); });
      }
    }).catch(function (e) { tip('定位失败：' + String((e && e.message) || e), true); });
  }
  // 「直接看文件内容」时，代码/文本类强制按文本打开：预览面板默认会把 .html 渲染成网页，
  //   但这里用户要看的是文件本体（源码），不是渲染效果。图片/PDF/Office 仍交给预览面板按类型处理。
  function previewKind(rel) {
    var m = /\.([A-Za-z0-9]+)$/.exec(String(rel || ''));
    var e = m ? m[1].toLowerCase() : '';
    return /^(md|markdown|txt|json|jsonc|js|mjs|cjs|ts|tsx|jsx|css|scss|less|py|bat|cmd|ps1|vbs|ini|cfg|conf|log|csv|srt|ass|vtt|yaml|yml|xml|sql|toml|sh|env|gitignore|html?|vue|java|c|h|cpp|cs|go|rs|php|rb|swift|kt)$/.test(e)
      ? 'text' : undefined;
  }
  // 文件面板对外挂的是 window.__kunFiles[面板id]（见 renderers['file'] 末尾）。
  //   场景 json 的 git 面板写了 filesPanel 就用它，没写就退回当前唯一的那个文件面板。
  function fileApi() {
    var m = (window.__kunFiles || {});
    var id = String((meta && meta.filesPanel) || '');
    if (id && m[id]) return m[id];
    var ks = Object.keys(m);
    return ks.length ? m[ks[0]] : null;
  }
  function locateInFiles(rel) {
    var fa = fileApi();
    if (!fa) return false;
    var full = repoFull(rel);
    try {
      if (typeof fa.locate === 'function') return !!fa.locate(full);
      // 老版本文件面板没 locate：至少把父目录翻过去（不能选中，但别什么都不做）
      if (typeof fa.open === 'function') { fa.open(full.replace(/\\[^\\]+$/, '')); return true; }
    } catch (e) { wbWarn(e, 'git.locateFiles'); }
    return false;
  }
  function openWorkFile(rel, row) {
    var to = null;
    try { to = previewTo(repoFull(rel), String(rel || ''), previewKind(rel), false); } catch (e) { to = { ok: false, err: String((e && e.message) || e) }; }
    if (!to || !to.ok) {
      tip('这块场景没有可用的预览面板，看不了文件内容：' + rel + '（' + ((to && to.err) || '未知原因') + '）', true);
      return;
    }
    if (row) row.classList.remove('g-busy');
    // 「看文件时文件目录面板要定位到该文件」：送预览后立刻让文件面板翻到父目录并选中这一行
    if (!locateInFiles(rel)) tip('文件内容已送到预览，但文件面板没有定位能力（重启一次工作台试试）', true);
  }
  function openChange(c, row) {
    if (openMode === 'diff') { openDiff(c.path, row); return; }
    // 工作区已删除的文件没有内容可看，退回删除 diff —— 不能给一张空预览
    if (stLetter(c.code) === 'D') { tip('工作区里这个文件已删除，改看删除 diff'); openDiff(c.path, row); return; }
    openWorkFile(c.path, row);
  }

  async function openDiff(rel, row) {
    var a = api();
    if (!a || !a.diff) { tip('这次启动的界面还没有 diff 能力 ⇒ 重启一次工作台', true); return; }
    if (row) row.classList.add('g-busy');
    var d = null;
    try { d = await a.diff(repo, rel); } catch (e) { d = { ok: false, err: String((e && e.message) || e) }; }
    if (row) row.classList.remove('g-busy');
    if (!d || !d.ok) { tip('✗ ' + ((d && d.err) || '取 diff 失败'), true); return; }
    // 1. 送预览：送不到就当场说清原因 + 给出临时文件路径（不再只发面板里 6 秒就没的小字）
    var to = previewTo(d.path, rel + '（工作区改动）', 'diff');
    if (!to.ok) { tip('diff 已生成，但送不到预览：' + to.err + '（文件：' + d.path + '）', true); return; }
    // 2. 送过去 ≠ 看见：500ms 回读一次，预览面板没接住就明确提示
    setTimeout(function () { verifyDiffShown(to.vp, d.path); }, 500);
  }
  // 历史详情双击 = 两栏 diff（2026-12-01 宿主：「像 IDEA 那样，双击看这次提交里这个文件改了什么」）
  //   左 = 第一父提交里那份，右 = 本提交里那份；数据走 kun:git:diff2，排版在预览面板。
  function openCommitFile(hash, rel) {
    var to = previewTo(repoFull(rel), rel + ' @ ' + String(hash || '').slice(0, 7), 'diff2', false,
      { repo: repo, file: rel, hash: hash, where: 'commit' });
    if (!to.ok) { tip('打不开两栏 diff：' + to.err, true); }
  }
  // 与工作区比较：左边那次提交、右边磁盘上现在这份（IDEA 的 "Show Diff with Working Tree"）
  function openCommitWorktree(hash, rel) {
    var to = previewTo(repoFull(rel), rel + ' @ ' + String(hash || '').slice(0, 7) + '  ↔  工作区', 'diff2', false,
      { repo: repo, file: rel, hash: hash, where: 'worktree' });
    if (!to.ok) tip('打不开两栏 diff：' + to.err, true);
  }
  // 老的单栏 diff（补丁原文）：留一个右键入口，习惯看 unified 的人不用换工具
  async function openCommitFileText(hash, rel, row) {
    var a = api();
    if (!a || !a.diff) { tip('这次启动的界面还没有 diff 能力 ⇒ 重启一次工作台', true); return; }
    if (row) row.classList.add('g-busy');
    var d = null;
    try { d = await a.diff(repo, rel, hash); } catch (e) { d = { ok: false, err: String((e && e.message) || e) }; }
    if (row) row.classList.remove('g-busy');
    if (!d || !d.ok) { tip('✗ ' + ((d && d.err) || '取 diff 失败'), true); return; }
    var to = previewTo(d.path, rel + ' @ ' + String(hash || '').slice(0, 7) + '（单栏）', 'diff');
    if (!to.ok) { tip('diff 已生成，但送不到预览：' + to.err + '（文件：' + d.path + '）', true); return; }
    setTimeout(function () { verifyDiffShown(to.vp, d.path); }, 500);
  }

  /* ---------- 右键菜单：Copy Hash / Copy Subject / Checkout Revision ---------- */
  var menu = el('div', 'g-menu');
  menu.style.display = 'none';
  wrap.appendChild(menu);
  // 用状态位记“开着没”，别只信 style.display —— 别的面板/皮肤脚本也可能碰到它的样式
  var menuOpen = false;
  function closeMenu() {
    if (!menuOpen) return;                 // 幂等：重复调用不打 DOM，避免和下面的监听互相触发
    menuOpen = false;
    menu.style.display = 'none';
    menu.innerHTML = '';
  }
  function copyText(t) {
    try {
      var ta = document.createElement('textarea');
      ta.value = t;
      ta.style.position = 'fixed'; ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      msg(ok ? '已复制：' + t : '复制失败');
    } catch (e) { msg('复制失败'); }
  }
  function openMenu(c, x, y) {
    menu.innerHTML = "";
    function item(label, fn, disabled, title) {
      var it = el('div', 'g-menu-item' + (disabled ? ' is-off' : ''), label);
      if (title) it.title = title;
      if (!disabled && fn) it.addEventListener('click', function () { closeMenu(); fn(); });
      // 灰条也得能点掉：以前点灰条毫无反应，菜单就一直挂在面板上
      else it.addEventListener('click', closeMenu);
      menu.appendChild(it);
    }
    item('Copy Hash', function () { copyText(c.full || c.hash); });
    item('Copy Subject', function () { copyText(c.subject || ''); });
    menu.appendChild(el('div', 'g-menu-sep'));
    item('Checkout Revision…', function () { checkoutRev(c); });
    item('Cherry-Pick…', null, true, '未开放：会产生冲突，需要交互解决');
    item('Revert Commit…', null, true, '未开放：会改写工作区，冲突得人工处理');
    item('Reset Current Branch…', null, true, '未开放：会丢提交');
    menuOpen = true;
    menu.style.display = 'block';
    var w = menu.offsetWidth || 190, h = menu.offsetHeight || 150;
    menu.style.left = Math.min(x, window.innerWidth - w - 8) + "px";
    // 2026-12-02：场景栏在窗口底部 —— 用 wbMenuTop 夹取，菜单底边停在栏上方
    menu.style.top = wbMenuTop(y, h) + "px";
  }
  async function checkoutRev(c) {
    var a = api();
    if (!a || !a.checkout) { msg('这次启动的界面还没有 checkout 能力 ⇒ 重启一次工作台'); return; }
    if (busy) return;
    busy = true;
    var r = null;
    try { r = await a.checkout(repo, c.full || c.hash, {}); } catch (e) { r = { ok: false, err: String((e && e.message) || e) }; }
    busy = false;
    if (r && r.ok) { await load(); msg('已切到 ' + c.hash + '（detached HEAD）'); }
    else if (r && r.code === 'dirty') { askCheckoutDirty(c, r.dirty); }
    else { msg('✗ ' + ((r && r.err) || '切换失败')); }
  }
  function askCheckoutDirty(c, n) {
    var box = el('div', 'g-ask');
    box.appendChild(el('span', 'g-ask-t', '工作区有 ' + n + ' 处未提交改动，仍要切到 ' + c.hash + '？'));
    var yes = el('button', 'g-btn', '仍然切换');
    var no = el('button', 'g-btn', '取消');
    yes.addEventListener('click', async function () {
      box.remove();
      var a = api();
      var r = null;
      try { r = await a.checkout(repo, c.full || c.hash, { force: true }); } catch (e) { r = { ok: false, err: String((e && e.message) || e) }; }
      if (r && r.ok) { await load(); msg('已切到 ' + c.hash + '（detached HEAD）'); }
      else msg('✗ ' + ((r && r.err) || '切换失败'));
    });
    no.addEventListener('click', function () { box.remove(); });
    box.appendChild(yes); box.appendChild(no);
    wrap.appendChild(box);
  }

  /* ---------- 远程：Push / Update（对着 IDEA 的 Push / Update Project）---------- */
  //   1. 有 upstream 直推、没有就 -u origin <当前分支>（面板不动工作区）
  //   2. Update（2026-11-18 重做）：主进程先判冲突——
  //      没冲突直接合（分叉也不再问「合并/变基」）；有冲突就列出文件，工作区一个字不动；
  //      只剩提交级冲突时可「合并并解决冲突」，把冲突带进工作区在面板里逐个处理。
  async function doPush() {
    var a = api();
    if (!a || !a.push) { tip('这次启动的界面还没有推送能力 ⇒ 重启一次工作台', true); return; }
    if (busy) { busyHint(); return; }
    busy = true;
    tip('开始推送（可能要几十秒）：推送没有按钮可看，跑完 / 失败都会再弹一条结果，别重复点', false, 8000);
    var r = null;
    try { r = await a.push(repo); } catch (e) { r = { ok: false, err: String((e && e.message) || e) }; }
    busy = false;
    await load();
    if (r && r.ok) tip('已推送 ' + r.branch + ' → ' + r.upstream + (r.newUpstream ? '（新建跟踪）' : ''));
    else if (r && r.code === 'behind') tip('✗ 远程有本地没有的提交，先点「更新」再推：' + r.err, true);
    else tip('✗ ' + ((r && r.err) || '推送失败'), true);
  }

  async function doPull(mode, allowConflict) {
    var a = api();
    if (!a || !a.pull) { tip('这次启动的界面还没有拉取能力 ⇒ 重启一次工作台', true); return; }
    if (busy) { busyHint(); return; }
    // 上一次拉取还留着合并现场：先处理完，别再叠一次合并
    if (data && data.merge && data.merge.active) { tip('先在上面的冲突卡里收尾（完成 / 放弃），再更新', true); return; }
    busy = true;
    pullConflict = null;
    beginRun(btnUpdate, mode === 'rebase' ? '变基' : '更新', mode === 'rebase'
      ? '开始变基更新：先 fetch 远程，再把本地提交接到它后面（可能要几十秒）…'
      : '开始更新：先 fetch 远程，再判断冲突并合并（可能要几十秒）…');
    var r = null;
    try { r = await a.pull(repo, { mode: mode, allowConflict: !!allowConflict }); } catch (e) { r = { ok: false, err: String((e && e.message) || e) }; }
    busy = false;
    endRun();                       // 动作结束就还原文案；下面各分支再发结果通知（失败 ≥8 秒）
    // 被本地改动挡住（不再 stash）：把文件摊出来，用户先提交或撤销
    if (r && (r.code === 'blocked-local' || r.code === 'blocked-staged')) {
      pullConflict = r;
      await load();
      setTab('changes');            // 卡片在变更页：不自动切过去，用户停在历史/分支页会以为「更新没反应」
      tip('先提交这些文件再更新（这里不自动 stash：恢复撞车会丢代码）：' + conflictCount(r) + ' 个文件', true, 12000);
      return;
    }
    // 纯提交级冲突（还没动工作区）：列出来，点「合并并解决冲突」才真合
    if (r && r.code === 'conflict' && !r.mergeInProgress) {
      pullConflict = r;
      await load();
      setTab('changes');
      tip('合并会冲突：' + conflictCount(r) + ' 个文件。点「合并并解决冲突」，冲突会留在工作区用合并编辑器解决', true);
      return;
    }
    await load();
    if (r && r.ok) {
      if (r.upToDate) tip('已是最新：远程没有新提交（什么都不用做）', false, 5000);
      else tip('已更新 ' + r.behind + ' 条（' + (r.mode === 'merge' ? '合并' : (r.mode === 'rebase' ? '变基' : '快进')) + (r.ahead ? '，本地未推送 ' + r.ahead + ' 条' : '') + '）', false, 5000);
    } else if (r && r.code === 'conflict' && r.mergeInProgress) {
      setTab('changes');            // 冲突现场已经落在工作区，直接把冲突卡摆到眼前
      tip('合并已留在工作区：' + ((r.unmerged || []).length) + ' 个文件有冲突，双击文件用合并编辑器逐个解决，全部标记后点「完成合并」', true, 12000);
    } else {
      tip('✗ ' + ((r && r.err) || '更新失败'), true);
    }
  }

  /* ---------- 冲突：拉取前预检 + 合并现场解决（2026-11-18）---------- */
  //   宿主原话：「有冲突让我通过工具先解决冲突再合并，没有冲突就直接合并，不用询问」。
  //   两张卡片：① pullConflict（还没动工作区）= 列出会冲突的文件 + 「先提交这些文件」；
  //             ② data.merge.active（合并已留在工作区）= 每文件「本地版 / 远程版 / 标记已解决」。
  function conflictCount(r) {
    return conflictPaths(r).length;     // 同一文件可能既脏又是提交级冲突，按路径去重后才是「N 个文件」
  }
  // 三份清单合成一张路径表：同一个文件可能既本地改过、又是提交级冲突，标签合并别去重两次
  function conflictPaths(r) {
    var out = [], at = {};
    [['dirtyHit', '本地未提交'], ['untrackedHit', '未跟踪会被覆盖'], ['staged', '已暂存'], ['commitConflicts', '双方都改了']].forEach(function (x) {
      ((r && r[x[0]]) || []).forEach(function (p) {
        if (at[p] !== undefined) { out[at[p]].tags.push(x[1]); return; }
        at[p] = out.length;
        out.push({ path: p, tags: [x[1]] });
      });
    });
    return out;
  }
  // 「先提交这些文件」：切到「全部」并把冲突文件全部勾上，光标放进提交框 —— 用户只需写信息按 Commit，
  //   提交完再点「更新」，这时本地改动已经进版本库，合并不再被挡住。
  function pickConflictFiles(r) {
    var rows = conflictPaths(r);
    cfg.active = 'all';
    saveCfg();
    rows.forEach(function (f) { picked[f.path] = true; });
    pullConflict = null;
    renderChanges(true);
    tip('已切到「全部」并勾上 ' + rows.length + ' 个文件：写提交信息 → Commit，再点「更新」');
    setTimeout(function () {
      var ta = paneChanges.querySelector('.g-msginput');
      if (ta) { try { ta.focus(); } catch (e) { wbWarn(e); } }
    }, 0);
  }
  async function conflictTake(path, side, label) {
    var a = api();
    if (!a || !a.conflictTake) { tip('这次启动的界面还没有冲突处理能力 ⇒ 重启一次工作台', true); return; }
    if (busy) { tip('上一件事还没干完，等它结束'); return; }
    busy = true;
    var r = null;
    try { r = await a.conflictTake(repo, path, side); } catch (e) { r = { ok: false, err: String((e && e.message) || e) }; }
    busy = false;
    if (!r || !r.ok) { tip('✗ ' + ((r && r.err) || '处理失败'), true); return; }
    await load();
    tip('已用' + (label || (side === 'theirs' ? '远程版' : '本地版')) + (r.deleted ? '（这一侧把文件删了 ⇒ 已删除）' : '') + '并标记已解决：' + path);
  }
  async function conflictMark(path) {
    var a = api();
    if (!a || !a.conflictMark) { tip('这次启动的界面还没有冲突处理能力 ⇒ 重启一次工作台', true); return; }
    if (busy) { tip('上一件事还没干完，等它结束'); return; }
    busy = true;
    var r = null;
    try { r = await a.conflictMark(repo, path); } catch (e) { r = { ok: false, err: String((e && e.message) || e) }; }
    busy = false;
    if (!r || !r.ok) { tip('✗ ' + ((r && r.err) || '标记失败'), true); return; }
    await load();
    tip('已标记已解决：' + path);
  }
  async function conflictContinue() {
    var a = api();
    if (!a || !a.conflictContinue) { tip('这次启动的界面还没有冲突处理能力 ⇒ 重启一次工作台', true); return; }
    if (busy) { tip('上一件事还没干完，等它结束'); return; }
    busy = true;
    var r = null;
    try { r = await a.conflictContinue(repo); } catch (e) { r = { ok: false, err: String((e && e.message) || e) }; }
    busy = false;
    if (r && r.code === 'unmerged') { await load(); tip('还有 ' + ((r.files || []).length) + ' 个文件没标记已解决', true); return; }
    if (r && r.code === 'local-conflict') {
      await load();
      tip('合并已提交，但本地改动恢复时冲突：' + ((r.unmerged || []).length) + ' 个文件，在冲突卡里继续处理', true);
      return;
    }
    if (!r || !r.ok) { tip('✗ ' + ((r && r.err) || '完成失败'), true); return; }
    await load();
    tip(r.concluded === 'local' ? '冲突已解决，本地改动留在工作区' : '合并已完成');
  }
  async function conflictAbort() {
    var a = api();
    if (!a || !a.conflictAbort) { tip('这次启动的界面还没有冲突处理能力 ⇒ 重启一次工作台', true); return; }
    if (busy) { tip('上一件事还没干完，等它结束'); return; }
    busy = true;
    var r = null;
    try { r = await a.conflictAbort(repo); } catch (e) { r = { ok: false, err: String((e && e.message) || e) }; }
    busy = false;
    if (!r || !r.ok) { tip('✗ ' + ((r && r.err) || '放弃失败'), true); return; }
    await load();
    tip(r.undone === 'local' ? '已放弃更新：回到拉取前，本地改动已恢复' : '已放弃合并，工作区回到拉取前的样子');
  }

  // 打开合并编辑器（预览面板 kind=merge）：上面对照本地 / 远程，下面直接改结果。
  //   2026-12-01 宿主定的流程：「选冲突文件 → 手动处理 → 再继续合并」，stash 不再参与。
  function openConflictMerge(path) {
    var to = previewTo(repoFull(path), path, 'merge', false, { repo: repo, file: path });
    if (!to.ok) tip('打不开合并编辑器：' + to.err, true);
  }

  // 冲突卡：合并现场（常驻在变更页顶部）或更新预检结果。一次只做一件事：
  //   现场 → 打开合并编辑器逐个文件解决 → 完成合并或放弃；预检 → 先提交，或把冲突带进工作区。
  function conflictBox() {
    var m = (data && data.merge) || null;
    var mergeOn = !!(m && m.active);
    var kind = (m && m.kind) || (mergeOn ? 'merge' : '');
    var pc = pullConflict;
    if (!mergeOn && !pc) return null;
    // 预检卡三种：被本地改动挡住 / 暂存区挡住 / 纯提交级冲突（可以带进工作区解决）
    var preKind = mergeOn ? '' : (pc.code === 'blocked-local' ? 'local' : (pc.code === 'blocked-staged' ? 'staged' : 'commit'));
    var rows = [];
    if (mergeOn) (m.files || []).forEach(function (f) { rows.push({ path: f.path, tags: ['冲突'], err: true }); });
    else if (preKind === 'local') {
      (pc.dirtyHit || []).forEach(function (p) { rows.push({ path: p, tags: ['本地改过'], err: false }); });
      (pc.untrackedHit || []).forEach(function (p) { rows.push({ path: p, tags: ['未跟踪，会被覆盖'], err: true }); });
    } else if (preKind === 'staged') {
      (pc.staged || []).forEach(function (p) { rows.push({ path: p, tags: ['已暂存'], err: false }); });
    } else {
      (pc.commitConflicts || []).forEach(function (p) { rows.push({ path: p, tags: ['双方都改了'], err: true }); });
    }
    var box = el('div', 'g-conflict' + (mergeOn ? ' is-live' : ' is-pre'));
    var head = el('div', 'g-conflict-h');
    var title = !mergeOn
      ? (preKind === 'local' ? '更新被本地改动挡住' : (preKind === 'staged' ? '暂存区还有没提交的改动' : '合并会冲突'))
      : (kind === 'unmerged' ? '冲突未解决' : '合并未完成');
    head.appendChild(el('span', 'g-conflict-t', title));
    head.appendChild(el('span', 'g-conflict-n', rows.length + ' 个文件'));
    if (!mergeOn) {
      var x = el('button', 'g-mini', '取消');
      x.title = '先不拉取了（什么都不改）';
      x.addEventListener('click', function () { pullConflict = null; renderChanges(); });
      head.appendChild(x);
    }
    box.appendChild(head);
    box.appendChild(el('div', 'g-conflict-sub', mergeOn
      ? '双击文件（或点「合并…」）打开合并编辑器：上面看本地 / 远程，下面直接改结果；改完点「保存并标记已解决」。全部标记完点「完成合并」。'
      : (preKind === 'local'
        ? '这些文件本地改过、远程也改了。这里不再自动 stash（stash 恢复时撞车会丢代码）：先提交这些改动（或撤销掉），再点「更新」。'
        : (preKind === 'staged'
          ? '暂存区里有没提交的改动，git 合并会拿索引当旧树直接拒单。先提交或取消暂存，再点「更新」。'
          : '这些文件双方都改过：点「合并并解决冲突」，冲突会原样留在工作区，用合并编辑器逐个解决。'))));
    var list = el('div', 'g-conflict-list');
    rows.forEach(function (f) {
      var row = el('div', 'g-cfrow');
      var p = el('span', 'g-cfpath', f.path);
      p.title = mergeOn ? '双击打开合并编辑器' : '双击看本地改动（diff）';
      p.addEventListener('dblclick', function () { if (mergeOn) openConflictMerge(f.path); else openDiff(f.path); });
      row.appendChild(p);
      f.tags.forEach(function (t) { row.appendChild(el('span', 'g-cftag' + (f.err ? ' is-err' : ' is-warn'), t)); });
      if (mergeOn) {
        // 方向：普通合并冲突 ours = 本地分支、theirs = 远程合进来那份。
        //   老版本 autostash 留下的「本地改动冲突」现场仍是反的，所以 kind=local 时对调。
        var localSide = kind === 'local' ? 'theirs' : 'ours';
        var remoteSide = kind === 'local' ? 'ours' : 'theirs';
        var mg = el('button', 'g-mini is-primary', '合并…');
        mg.title = '打开合并编辑器：逐块选本地 / 远程，或直接改结果（推荐）';
        mg.addEventListener('click', function () { openConflictMerge(f.path); });
        row.appendChild(mg);
        [['本地版', localSide], ['远程版', remoteSide]].forEach(function (s) {
          var b = el('button', 'g-mini', s[0]);
          b.title = '整份用这一侧覆盖（' + (s[1] === 'ours' ? 'git checkout --ours' : 'git checkout --theirs') + '；这一侧没有文件就是删除）';
          b.addEventListener('click', function () { conflictTake(f.path, s[1], s[0]); });
          row.appendChild(b);
        });
        var mk = el('button', 'g-mini', '标记');
        mk.title = '文件已经改好 ⇒ git add；还有冲突的文件不能完成合并';
        mk.addEventListener('click', function () { conflictMark(f.path); });
        row.appendChild(mk);
      }
      row.addEventListener('contextmenu', function (e) { e.preventDefault(); e.stopPropagation(); openConflictFileMenu(f.path, e.clientX, e.clientY); });
      list.appendChild(row);
    });
    if (mergeOn && !rows.length) list.appendChild(el('div', 'g-empty', '所有冲突都已标记解决，点「完成合并」收尾'));
    box.appendChild(list);
    var foot = el('div', 'g-conflict-f');
    if (mergeOn) {
      // 危险操作两步确认：第一次点只是「上膛」，4 秒内再点才真的放弃
      //   merge = 合并还没提交 ⇒ merge --abort；local = 合并已提交、本地改动恢复时撞车 ⇒ reset 回 ORIG_HEAD + 恢复 autostash
      var canAbort = kind === 'merge' || !!(m && m.autostash);
      var abortLabel = kind === 'merge' ? '放弃合并' : '放弃更新';
      if (canAbort) {
        var abort = el('button', 'g-btn', abortLabel);
        abort.title = kind === 'merge' ? '回到合并前的工作区（点两次确认）' : '回到拉取前，并把本地改动恢复出来（点两次确认）';
        abort.addEventListener('click', function () {
          if (!abort.classList.contains('is-armed')) {
            abort.classList.add('is-armed');
            abort.textContent = '确认放弃？';
            setTimeout(function () { if (abort.parentNode) { abort.classList.remove('is-armed'); abort.textContent = abortLabel; } }, 4000);
            return;
          }
          conflictAbort();
        });
        foot.appendChild(abort);
      }
      var done = el('button', 'g-btn g-primary', kind === 'merge' ? '完成合并' : '完成');
      done.title = kind === 'merge' ? '所有冲突文件都标记解决后，生成合并提交' : '老版本留下的本地改动冲突收尾';
      done.addEventListener('click', conflictContinue);
      foot.appendChild(done);
    } else {
      // 挡住的两类：先提交；纯提交级冲突：把冲突带进工作区
      if (preKind === 'local' || preKind === 'staged') {
        var bCommit = el('button', 'g-btn', '勾选这些文件去提交');
        bCommit.title = '切到「全部」并勾上这些文件；写提交信息 → Commit，再点「更新」';
        bCommit.addEventListener('click', function () { pickConflictFiles(pc); });
        foot.appendChild(bCommit);
      }
      if (pc.canForceMerge) {
        var force = el('button', 'g-btn g-primary', '合并并解决冲突');
        force.title = '直接合并（不动 stash）：冲突会留在工作区，用合并编辑器逐个解决';
        force.addEventListener('click', function () { pullConflict = null; doPull('merge', true); });
        foot.appendChild(force);
      }
    }
    box.appendChild(foot);
    return box;
  }

  /* ---------- 右键菜单（空白处 / 变更列表）：Update · Push · Fetch ---------- */
  //   为什么要这一层：提交行、分支行各有自己的菜单，但「把本地提交推上去」「把远程更新拉下来」
  //   跟具体某一行无关，得有个不挑目标位置的入口。
  function openRepoMenu(x, y) {
    menu.innerHTML = '';
    function item(label, fn, disabled, title) {
      var it = el('div', 'g-menu-item' + (disabled ? ' is-off' : ''), label);
      if (title) it.title = title;
      if (!disabled && fn) it.addEventListener('click', function () { closeMenu(); fn(); });
      menu.appendChild(it);
    }
    var ahead = (data && data.ahead) || 0;
    var behind = (data && data.behind) || 0;
    var up = (data && data.upstream) || '@{u}';
    item('更新（fetch + 合并）…', function () { doPull('merge'); }, false,
      '拉 ' + up + (behind ? '（落后 ' + behind + ' 条）' : '（已是最新）') + '：没冲突直接合，有冲突列文件');
    item('更新（变基）…', function () { doPull('rebase'); }, false, '把本地提交接到远程后面（会改写本地提交哈希；冲突则自动回滚）');
    item('Push（推送）…', function () { doPush(); }, false,
      '推到 ' + up + (ahead ? '（领先 ' + ahead + ' 条）' : '（没有未推送提交）'));
    item('获取（只取远程引用）', function () { doFetch(); }, false, '不动工作区，只更新远程分支引用');
    menu.appendChild(el('div', 'g-menu-sep'));
    item('Refresh（刷新面板）', function () { load(); }, false);
    menuOpen = true;
    menu.style.display = 'block';
    var w = menu.offsetWidth || 200, h = menu.offsetHeight || 160;
    menu.style.left = Math.min(x, window.innerWidth - w - 8) + 'px';
    menu.style.top = wbMenuTop(y, h) + 'px';
  }

  /* ---------- 分支选择（IDEA 的 branch 下拉） ---------- */
  function closePop() {
    pop.style.display = 'none';
    pop.innerHTML = '';
    pop.style.width = ''; pop.style.left = ''; pop.style.top = ''; pop.style.maxHeight = '';
    picker = false; popMode = ''; popBtn = null;
  }
  function currentCommits() {
    return (logData && logData.ok && logData.commits) || (data && data.commits) || [];
  }

  async function refreshLog() {
    var a = api();
    if (!a) return;
    var cur = (data && (data.current || data.branch)) || '';
    if (!viewRev || viewRev === cur) { logData = null; if (tab === 'log') renderLog(); return; }
    if (!a.log) { msg('这次启动的界面还没有按分支查历史的能力 ⇒ 重启一次工作台'); return; }
    var ep = repoEpoch;
    var r = null;
    try { r = await a.log(repo, viewRev); } catch (e) { r = { ok: false, err: String((e && e.message) || e) }; }
    if (dead || ep !== repoEpoch) return;
    logData = r && r.ok ? { ok: true, commits: r.commits || [] } : { ok: false, err: (r && r.err) || '读不到该分支历史', commits: [] };
    if (tab === 'log') renderLog();
  }

  function viewBranch(name) {
    var cur = (data && (data.current || data.branch)) || '';
    viewRev = name === cur ? '' : name;
    closePop();
    refreshLog();
  }

  function openBranchMenu(b, isRemote, x, y) {
    menu.innerHTML = '';
    function item(label, fn, disabled, title) {
      var it = el('div', 'g-menu-item' + (disabled ? ' is-off' : ''), label);
      if (title) it.title = title;
      if (!disabled && fn) it.addEventListener('click', function () { closeMenu(); fn(); });
      else if (disabled) it.addEventListener('click', closeMenu);   // 灰条也能点掉，别让菜单赖着
      menu.appendChild(it);
    }
    if (isRemote) {
      item('Checkout as New Local Branch…', function () { switchTo(b.name, true); });
    } else {
      var cur = (data && (data.current || data.branch)) || '';
      var isCur = b.name === cur;
      item('Checkout', function () { switchTo(b.name, false); }, isCur, isCur ? '已经是当前分支' : '');
      // 推拉只对当前分支有意义（其它分支得先 Checkout），所以非当前分支置灰并写清原因
      item('Update（拉取）…', function () { doPull('merge'); }, !isCur, isCur ? '拉 ' + (b.upstream || '@{u}') + ' 的更新（没冲突直接合）' : '只能更新当前分支：先 Checkout 它');
      item('Push（推送）…', function () { doPush(); }, !isCur, isCur ? '推到 ' + (b.upstream || 'origin/' + b.name) : '只能推当前分支：先 Checkout 它');
    }
    item('Show History', function () { viewBranch(b.name); });
    menu.appendChild(el('div', 'g-menu-sep'));
    item('Copy Branch Name', function () { copyText(b.name); });
    menuOpen = true;
    menu.style.display = 'block';
    var w = menu.offsetWidth || 200, h = menu.offsetHeight || 120;
    menu.style.left = Math.min(x, window.innerWidth - w - 8) + 'px';
    menu.style.top = wbMenuTop(y, h) + 'px';
  }

  function openPop() {
    if (picker && popMode === 'branch') { closePop(); return; }
    if (!data || !data.ok) { msg('还没读到分支信息，先 ⟳'); return; }
    picker = true;
    popMode = 'branch';
    popBtn = btnBranch;
    pop.innerHTML = '';
    pop.scrollTop = 0;
    // scope 下拉会改宽高/位置，分支下拉回到 CSS 默认（工具栏下方一整块）
    pop.style.width = '';
    pop.style.left = '';
    pop.style.top = '';
    pop.style.maxHeight = '';
    closeMenu();
    var search = document.createElement('input');
    search.className = 'g-filter g-pop-search';
    search.placeholder = '搜索分支';
    search.spellcheck = false;
    pop.appendChild(search);
    var body = el('div', 'g-pop-body');
    pop.appendChild(body);
    var hint = el('div', 'g-pop-hint', '双击看该分支历史 · 右键切换 / 推拉 / 复制');
    pop.appendChild(hint);

    function mark(row) {
      var all = body.querySelectorAll('.g-pop-row');
      for (var i = 0; i < all.length; i++) all[i].classList.remove('is-sel');
      row.classList.add('is-sel');
    }

    function paint(q) {
      body.innerHTML = '';
      var kw = String(q || '').trim().toLowerCase();
      var cur = data.current || '';
      body.appendChild(el('div', 'g-pop-head', 'HEAD'));
      var head = el('div', 'g-pop-row is-cur' + ((viewRev === '' || viewRev === cur) ? ' is-sel' : ''));
      head.appendChild(el('span', 'g-pop-check', '✓'));
      head.appendChild(el('span', 'g-pop-name', data.branch || cur || '(detached)'));
      if (data.ahead) head.appendChild(el('span', 'g-up', '↑' + data.ahead));
      if (data.behind) head.appendChild(el('span', 'g-down', '↓' + data.behind));
      head.title = '当前分支：双击看它的历史';
      head.addEventListener('click', function () { mark(head); });
      head.addEventListener('dblclick', function () { viewBranch(cur); });
      body.appendChild(head);

      var locals = ((data.branches && data.branches.local) || []).filter(function (b) { return !kw || b.name.toLowerCase().indexOf(kw) >= 0; });
      body.appendChild(el('div', 'g-pop-head', '本地'));
      if (!locals.length) body.appendChild(el('div', 'g-empty', '没有匹配的本地分支'));
      locals.forEach(function (b) {
        var row = el('div', 'g-pop-row' + (b.name === cur ? ' is-cur' : '') + (viewRev === b.name ? ' is-sel' : ''));
        row.appendChild(el('span', 'g-pop-check', b.name === cur ? '✓' : ''));
        row.appendChild(el('span', 'g-pop-name', b.name));
        if (b.ahead) row.appendChild(el('span', 'g-up', '↑' + b.ahead));
        if (b.behind) row.appendChild(el('span', 'g-down', '↓' + b.behind));
        if (b.when) row.appendChild(el('span', 'g-pop-when', b.when));
        row.title = (b.upstream ? 'upstream: ' + b.upstream + '\n' : '') + (b.subject || '') + '\n双击：看历史　右键：切换 / 推拉';
        row.addEventListener('click', function () { mark(row); });
        row.addEventListener('dblclick', function () { viewBranch(b.name); });
        row.addEventListener('contextmenu', function (e) { e.preventDefault(); e.stopPropagation(); openBranchMenu(b, false, e.clientX, e.clientY); });
        body.appendChild(row);
      });

      var remotes = ((data.branches && data.branches.remote) || []).filter(function (b) { return !kw || b.name.toLowerCase().indexOf(kw) >= 0; });
      body.appendChild(el('div', 'g-pop-head', '远程'));
      if (!remotes.length) body.appendChild(el('div', 'g-empty', '没有匹配的远程分支'));
      remotes.forEach(function (b) {
        var row = el('div', 'g-pop-row is-remote' + (viewRev === b.name ? ' is-sel' : ''));
        row.appendChild(el('span', 'g-pop-check', ''));
        row.appendChild(el('span', 'g-pop-name', b.name));
        if (b.when) row.appendChild(el('span', 'g-pop-when', b.when));
        row.title = b.name + '\n双击：看历史　右键：检出新本地分支';
        row.addEventListener('click', function () { mark(row); });
        row.addEventListener('dblclick', function () { viewBranch(b.name); });
        row.addEventListener('contextmenu', function (e) { e.preventDefault(); e.stopPropagation(); openBranchMenu(b, true, e.clientX, e.clientY); });
        body.appendChild(row);
      });
    }
    paint('');
    search.addEventListener('input', function () { paint(search.value); });
    pop.style.display = 'block';
    setTimeout(function () { try { search.focus(); } catch (e) { wbWarn(e) } }, 0);
  }

  /* ---------- 变更单 / 不参与提交：卡片式弹层 ---------- */
  // 2026-11-17 宿主：「你好好设计一下UI和交互，现在太反人类了」——
  //   旧版把所有东西塞进工具栏「◧」的一个长弹层里，入口看不见、层级也分不清。
  //   新版：变更单切换在「变更」页签顶部一条 scope 栏；管理 / 规则 / 移动 / 排除各用一张卡片，
  //   一次只做一件事，遮罩点击 / ✕ / Esc 都能关。
  function closeModal() {
    if (!curModal) return;
    try { curModal.remove(); } catch (e) { wbWarn(e); }
    curModal = null;
  }
  function openModal(title, sub) {
    closeModal();
    var mask = el('div', 'g-mask');
    var box = el('div', 'g-modal');
    var h = el('div', 'g-modal-h');
    h.appendChild(el('span', 'g-modal-t', title));
    var x = el('button', 'g-ico g-modal-x', '✕');
    x.title = '关闭（Esc）';
    x.addEventListener('click', closeModal);
    h.appendChild(x);
    box.appendChild(h);
    if (sub) box.appendChild(el('div', 'g-modal-sub', sub));
    var body = el('div', 'g-modal-b');
    box.appendChild(body);
    box.__body = body;
    mask.appendChild(box);
    mask.addEventListener('mousedown', function (e) { if (e.target === mask) closeModal(); });
    wrap.appendChild(mask);
    curModal = mask;
    closePop();
    closeMenu();
    return box;
  }
  function confirmModal(title, sub, okLabel, onOk) {
    var box = openModal(title, sub);
    var foot = el('div', 'g-modal-f');
    var no = el('button', 'g-btn', '取消');
    no.addEventListener('click', closeModal);
    var ok = el('button', 'g-btn g-primary', okLabel || '确定');
    ok.addEventListener('click', function () { closeModal(); onOk(); });
    foot.appendChild(no); foot.appendChild(ok);
    box.appendChild(foot);
  }
  function openListManager(focusAdd) {
    var box = openModal('变更单', '给一组文件起个名字，分开看、分开提交。只影响这个面板的显示与提交范围，不动 git 索引。');
    var body = box.__body;
    var list = el('div', 'g-mlist');
    if (!cfg.lists.length) list.appendChild(el('div', 'g-empty', '还没有变更单：在下面输入名字就能建一个。'));
    cfg.lists.forEach(function (l) {
      var row = el('div', 'g-mrow');
      var nm = document.createElement('input');
      nm.className = 'g-min';
      nm.value = l.name;
      nm.title = '就地重命名（回车或失焦保存）';
      nm.addEventListener('change', function () {
        renameList(l.id, nm.value);
        var now = findList(l.id);
        if (now) nm.value = now.name;      // 重名 / 空名字被拒时把输入框拉回真名
      });
      row.appendChild(nm);
      row.appendChild(el('span', 'g-mrow-n', String(countOfList(l)) + ' 个文件'));
      var bUse = el('button', 'g-mini', cfg.active === l.id ? '当前组' : '只看这组');
      bUse.disabled = cfg.active === l.id;
      bUse.title = '切到这个变更单';
      bUse.addEventListener('click', function () { setActive(l.id); closeModal(); });
      row.appendChild(bUse);
      var armed = false;
      var bDel = el('button', 'g-mini g-mini-danger', '删除');
      bDel.title = '两步确认：点一下变「确认删除」，再点一下才真删';
      bDel.addEventListener('click', function () {
        if (!armed) {
          armed = true; bDel.textContent = '确认删除'; bDel.classList.add('is-armed');
          setTimeout(function () {
            if (!bDel.parentNode) return;
            armed = false; bDel.textContent = '删除'; bDel.classList.remove('is-armed');
          }, 3000);
          return;
        }
        delList(l.id); openListManager();
      });
      row.appendChild(bDel);
      list.appendChild(row);
    });
    body.appendChild(list);
    var add = el('div', 'g-madd');
    var inp = document.createElement('input');
    inp.className = 'g-modal-in';
    inp.placeholder = '新建变更单（名字，最多 24 字）';
    inp.spellcheck = false;
    var b = el('button', 'g-btn g-primary', '新建');
    var doAdd = function () {
      var id = newList(inp.value);
      if (!id) return;
      inp.value = '';
      if (data && data.ok) renderChanges();
      openListManager(true);
    };
    b.addEventListener('click', doAdd);
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.keyCode === 13) { e.preventDefault(); doAdd(); }
    });
    add.appendChild(inp); add.appendChild(b);
    body.appendChild(add);
    body.appendChild(el('div', 'g-modal-hint', '建完把文件拖到组头上，或右键文件 →「移动到变更单…」。删除只删分组，文件回「未归组」。'));
    if (focusAdd) setTimeout(function () { try { inp.focus(); } catch (e) { wbWarn(e); } }, 0);
  }
  function openSkipManager() {
    var box = openModal('不参与提交', '按路径排除：命中的文件照样列在变更里（置灰 + ⊘），但不进提交。只在这个面板生效，不代替 .gitignore。');
    var body = box.__body;
    var ch = (data && data.changes) || [];
    // 1. 从当前改动的目录一键加规则（省得手打一长串路径）
    var dirs = {}, order = [];
    ch.forEach(function (c) {
      var d = pathBits(c.path).dir;
      if (!d || dirs[d]) return;
      dirs[d] = 1; order.push(d);
    });
    if (order.length) {
      var chips = el('div', 'g-mchips');
      chips.appendChild(el('span', 'g-mini-t', '从当前改动的目录一键加：'));
      order.slice(0, 10).forEach(function (d) {
        var rule = d.replace(/\/+$/, '');
        var on = cfg.exclude.indexOf(rule) >= 0;
        var chip = el('button', 'g-chip2' + (on ? ' is-on' : ''), rule + (on ? ' ✓' : ''));
        chip.title = on ? ('已经在规则里：' + rule) : ('把整个目录设成不参与提交：' + rule);
        if (!on) chip.addEventListener('click', function () { addRule(d); openSkipManager(); });
        chips.appendChild(chip);
      });
      body.appendChild(chips);
    }
    // 2. 已有规则 + 命中当前改动的条数
    var rl = el('div', 'g-mlist');
    if (!cfg.exclude.length) rl.appendChild(el('div', 'g-empty', '还没有规则。下面加一条，或用上面的目录。'));
    cfg.exclude.forEach(function (r) {
      var hits = ch.filter(function (c) { return ruleHit(c.path, r); }).length;
      var row = el('div', 'g-mrow');
      var rr = el('span', 'g-mrow-rule', r);
      rr.title = r;
      row.appendChild(rr);
      row.appendChild(el('span', 'g-mrow-n', hits ? ('命中 ' + hits + ' 个改动') : '当前没命中'));
      var x = el('button', 'g-mini', '移除');
      x.title = '删掉这条规则（这些文件重新能提交）';
      x.addEventListener('click', function () { delRule(r); openSkipManager(); });
      row.appendChild(x);
      rl.appendChild(row);
    });
    body.appendChild(rl);
    // 3. 手加一条：目录前缀 / 单文件 / 通配
    var add = el('div', 'g-madd');
    var inp = document.createElement('input');
    inp.className = 'g-modal-in';
    inp.placeholder = '目录前缀（引擎数据/）· 单文件全路径 · 通配（*.log）';
    inp.spellcheck = false;
    var b = el('button', 'g-btn g-primary', '添加');
    var doAdd = function () { var v = inp.value.trim(); if (!v) return; if (addRule(v)) openSkipManager(); };
    b.addEventListener('click', doAdd);
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.keyCode === 13) { e.preventDefault(); doAdd(); }
    });
    add.appendChild(inp); add.appendChild(b);
    body.appendChild(add);
    body.appendChild(el('div', 'g-modal-hint', '目录规则会连以后新加的文件一起挡住；单个文件规则只挡这一条路径。'));
  }
  // scope 下拉：贴着「变更单」按钮展开，列出全部 / 未归组 / 各个组（带计数）
  function openScopePop() {
    if (picker && popMode === 'scope') { closePop(); return; }
    picker = true;
    popMode = 'scope';
    popBtn = scopeBtn;
    closeMenu();
    pop.innerHTML = '';
    pop.appendChild(el('div', 'g-pop-head', '变更单（只影响「变更」页签显示与提交范围）'));
    function row(label, id, n, mark, title) {
      var r = el('div', 'g-pop-row' + (mark ? ' is-sel' : ''));
      r.appendChild(el('span', 'g-pop-check', mark ? '✓' : ''));
      r.appendChild(el('span', 'g-pop-name', label));
      r.appendChild(el('span', 'g-pop-when', String(n)));
      if (title) r.title = title;
      r.addEventListener('click', function () { setActive(id); closePop(); });
      pop.appendChild(r);
      return r;
    }
    var ch = (data && data.changes) || [];
    row('全部（不分组）', 'all', ch.length, cfg.active === 'all', '看所有变更，提交范围也跨组');
    row('未归组', 'default', unassignedCount(), cfg.active === 'default', '还没归进任何变更单的文件');
    cfg.lists.forEach(function (l) {
      row(l.name, l.id, countOfList(l), cfg.active === l.id, '只看这一组：提交也只提交这一组里勾上的');
    });
    pop.appendChild(el('div', 'g-menu-sep'));
    var add = el('div', 'g-pop-row g-pop-add', '＋ 新建变更单…');
    add.addEventListener('click', function () { closePop(); openListManager(true); });
    pop.appendChild(add);
    var man = el('div', 'g-pop-row', '管理变更单…');
    man.title = '重命名 / 删除 / 看每组有多少文件';
    man.addEventListener('click', function () { closePop(); openListManager(); });
    pop.appendChild(man);
    pop.appendChild(el('div', 'g-pop-hint', '点组名切换 · 文件可以拖到组头上归组 · 右键文件有更多操作'));
    // 按触发按钮定位（宽度 260px，别铺满整块面板）
    var wr = wrap.getBoundingClientRect();
    var br = scopeBtn.getBoundingClientRect();
    pop.style.width = '260px';
    pop.style.maxHeight = '60%';
    pop.style.left = Math.max(4, Math.min(br.left - wr.left, wrap.clientWidth - 268)) + 'px';
    pop.style.top = (br.bottom - wr.top + 4) + 'px';
    pop.style.display = 'block';
  }


  function setActive(id) {
    if (id !== 'all' && id !== 'default' && !findList(id)) return;
    if (cfg.active === id) return;
    stashDraft();                       // 先把当前输入框里的字存回当前组
    cfg.active = id;
    draftMsg = draftOf(id);             // 再换出目标组的草稿
    saveCfg();
    if (data && data.ok) renderChanges(true);
  }

  function newList(name) {
    var n = cleanName(name);
    if (!n) { tip('变更单名字不能为空', true); return ''; }
    if (n === '未归组' || n === '全部') { tip('「' + n + '」是内置分组名，换一个', true); return ''; }
    if (cfg.lists.some(function (l) { return l.name === n; })) { tip('已经有同名的变更单「' + n + '」', true); return ''; }
    var l = { id: uid(), name: n, files: [], msg: '' };
    cfg.lists.push(l);
    saveCfg();
    return l.id;
  }

  function renameList(id, name) {
    var l = findList(id), n = cleanName(name);
    if (!l) return;
    if (!n) { tip('变更单名字不能为空', true); return; }
    if (n === '未归组' || n === '全部') { tip('「' + n + '」是内置分组名，换一个', true); return; }
    if (cfg.lists.some(function (x) { return x.id !== id && x.name === n; })) { tip('已经有同名的变更单「' + n + '」', true); return; }
    l.name = n;
    saveCfg();
    if (data && data.ok) renderChanges();
  }

  function delList(id) {
    var l = findList(id);
    if (!l) return;
    cfg.lists = cfg.lists.filter(function (x) { return x.id !== id; });
    if (cfg.active === id) { cfg.active = 'all'; draftMsg = draftOf('all'); }
    saveCfg();
    if (data && data.ok) renderChanges();
    tip('已删除变更单「' + l.name + '」，文件回「未归组」');
  }

  function addRule(rule) {
    var r = String(rule || '').replace(/\\/g, '/').replace(/^\.\//, '').trim().replace(/\/+$/, '');
    if (!r) return false;
    if (cfg.exclude.indexOf(r) >= 0) { tip('这条规则已经有了：' + r); return true; }
    if (cfg.exclude.length >= 100) { tip('规则太多了（上限 100 条）', true); return false; }
    cfg.exclude.push(r);
    // 刚被排除的文件如果之前勾过，把勾去掉 —— 别留一个「看不见的已勾」状态
    ((data && data.changes) || []).forEach(function (c) {
      if (ruleHit(c.path, r)) delete picked[c.path];
    });
    saveCfg();
    if (data && data.ok) renderChanges();
    tip('已加入「不参与提交」：' + r);
    return true;
  }

  function delRule(rule) {
    cfg.exclude = cfg.exclude.filter(function (x) { return x !== rule; });
    saveCfg();
    if (data && data.ok) renderChanges();
    tip('已移除规则：' + rule);
  }

  function openMenuAtPoint(x, y, w0, h0) {
    menuOpen = true;
    menu.style.display = 'block';
    var w = menu.offsetWidth || w0 || 200, h = menu.offsetHeight || h0 || 160;
    menu.style.left = Math.min(x, window.innerWidth - w - 8) + 'px';
    // 2026-12-02：组头 / 分支 / 冲突这些「⋯」菜单同样避开底部场景栏
    menu.style.top = wbMenuTop(y, h) + 'px';
  }
  function openMenuAtEl(anchor, w0, h0) {
    var r = anchor.getBoundingClientRect();
    openMenuAtPoint(r.right - (w0 || 210), r.bottom + 4, w0 || 210, h0 || 180);
  }
  // 组头的「⋯」：提交本组 / 勾选 / 重命名 / 移动 / 删除
  function openGroupMenu(g, anchor) {
    menu.innerHTML = '';
    function item(label, fn, disabled, title) {
      var it = el('div', 'g-menu-item' + (disabled ? ' is-off' : ''), label);
      if (title) it.title = title;
      if (!disabled && fn) it.addEventListener('click', function () { closeMenu(); fn(); });
      else it.addEventListener('click', closeMenu);
      menu.appendChild(it);
    }
    if (g.files.length) {
      item('提交这一组…', function () { commitScope(g); }, false, '切到这一组并跳到提交框（仍要先勾文件）');
      item('勾选这一组全部', function () {
        g.files.forEach(function (c) { if (!isSkip(c.path)) picked[c.path] = true; });
        updateChecks();
      }, false, '只勾可提交的；⊘ 的行会被跳过');
      item('清空这一组勾选', function () {
        g.files.forEach(function (c) { delete picked[c.path]; });
        updateChecks();
      });
      menu.appendChild(el('div', 'g-menu-sep'));
    }
    if (g.list) {
      item('重命名…', function () {
        askName('重命名变更单', g.name, function (name) { renameList(g.list.id, name); });
      });
      item('把这一组移到别的变更单…', function () { moveModal(g.list.files, true); }, !g.list.files.length, '整组文件一起换组');
      item('移出变更单（回「未归组」）', function () {
        movePaths(g.list.files, 'default');
        tip('已移出「' + g.name + '」');
      }, !g.list.files.length);
      menu.appendChild(el('div', 'g-menu-sep'));
      item('删除这个变更单', function () {
        confirmModal('删除变更单「' + g.name + '」', '只删分组，不动工作区文件；里面的文件会回到「未归组」。', '删除', function () { delList(g.list.id); });
      });
    } else {
      item('把这一组里勾选的文件归到新变更单…', function () {
        var ps = g.files.filter(function (c) { return picked[c.path] === true && !isSkip(c.path); })
          .map(function (c) { return c.path; });
        if (!ps.length) { tip('先勾上这一组里要移动的文件', true); return; }
        moveModal(ps);
      }, false, '只动这一组里已经勾上的文件');
    }
    openMenuAtEl(anchor, 210, 190);
  }
  function openFileMenu(c, x, y) {
    menu.innerHTML = '';
    function item(label, fn, disabled, title) {
      var it = el('div', 'g-menu-item' + (disabled ? ' is-off' : ''), label);
      if (title) it.title = title;
      if (!disabled && fn) it.addEventListener('click', function () { closeMenu(); fn(); });
      else it.addEventListener('click', closeMenu);
      menu.appendChild(it);
    }
    item('复制路径', function () { copyText(c.path); });
    item('定位到文件目录', function () { revealRepoFile(c.path); }, false, '资源管理器打开这个文件所在目录并选中它');
    menu.appendChild(el('div', 'g-menu-sep'));
    // 单次指定查看方式：不想改全局双击习惯时，从这里直接选
    item('看文件内容', function () {
      if (stLetter(c.code) === 'D') { tip('工作区里这个文件已删除，没有内容可看；请用「看改动 diff」', true); return; }
      openWorkFile(c.path);
    });
    item('看改动 diff', function () { openDiff(c.path); });
    // 勾了多个文件时，右键其中一个就把勾选的一起移动 —— 比一个个拖快
    var all = checkedFiles().map(function (x) { return x.path; });
    var paths = (all.length > 1 && all.indexOf(c.path) >= 0) ? all : [c.path];
    var anyGrouped = paths.some(function (p) { return !!listOfPath(p); });
    menu.appendChild(el('div', 'g-menu-sep'));
    item((paths.length > 1 ? '移动勾选的 ' + paths.length + ' 个文件…' : '移动到变更单…'), function () { moveModal(paths); });
    item('从变更单移出', function () { movePaths(paths, 'default'); tip('已移出到「未归组」'); }, !anyGrouped, anyGrouped ? '' : '本来就没归组');
    item('新建变更单并移入…', function () {
      askName('新建变更单', '', function (name) {
        var id = newList(name);
        if (id) movePaths(paths, id);
      });
    });
    menu.appendChild(el('div', 'g-menu-sep'));
    item('设为不参与提交…', function () { openFileSkip(c); }, false, '选「仅这个文件」或「整个目录」');
    // 删除放最后（危险项沉底）：只对磁盘上的文件有效；已经「D」的文件没得删
    menu.appendChild(el('div', 'g-menu-sep'));
    item('删除文件…', function () { deleteRepoFile(c.path); }, stLetter(c.code) === 'D',
      stLetter(c.code) === 'D' ? '工作区里已经没有这个文件了' : '移到系统回收站，可从回收站恢复');
    openMenuAtPoint(x, y, 230, 250);
  }
  // 历史详情里单个文件的右键菜单：定位到目录 / 复制路径 / 看这次提交的改动。
  function openDetailFileMenu(f, hash, x, y) {
    menu.innerHTML = '';
    function item(label, fn, disabled, title) {
      var it = el('div', 'g-menu-item' + (disabled ? ' is-off' : ''), label);
      if (title) it.title = title;
      if (!disabled && fn) it.addEventListener('click', function () { closeMenu(); fn(); });
      else it.addEventListener('click', closeMenu);
      menu.appendChild(it);
    }
    item('定位到文件目录', function () { revealRepoFile(f.path); }, false, '资源管理器打开这个文件所在目录并选中它');
    item('复制路径', function () { copyText(f.path); });
    menu.appendChild(el('div', 'g-menu-sep'));
    item('看这次提交里的改动', function () { openCommitFile(hash, f.path); }, false, '左右两栏：左边第一父提交、右边这次提交');
    item('看改动（单栏补丁）', function () { openCommitFileText(hash, f.path); }, false, '习惯 unified 补丁的人用这条');
    item('与工作区比较', function () { openCommitWorktree(hash, f.path); }, false, '左边这次提交、右边磁盘上现在的内容');
    openMenuAtPoint(x, y, 240, 180);
  }
  // 冲突卡里单个文件的右键菜单：定位到目录 / 复制路径 / 看内容或 diff。
  function openConflictFileMenu(path, x, y) {
    menu.innerHTML = '';
    function item(label, fn, disabled, title) {
      var it = el('div', 'g-menu-item' + (disabled ? ' is-off' : ''), label);
      if (title) it.title = title;
      if (!disabled && fn) it.addEventListener('click', function () { closeMenu(); fn(); });
      else it.addEventListener('click', closeMenu);
      menu.appendChild(it);
    }
    item('定位到文件目录', function () { revealRepoFile(path); }, false, '资源管理器打开这个文件所在目录并选中它');
    item('复制路径', function () { copyText(path); });
    menu.appendChild(el('div', 'g-menu-sep'));
    item('看文件内容', function () { openWorkFile(path); });
    item('看改动 diff', function () { openDiff(path); });
    openMenuAtPoint(x, y, 220, 170);
  }
  // 单文件设排除：别默认整目录 —— 二选一，写清规则长什么样
  function openFileSkip(c) {
    var bits = pathBits(c.path);
    var box = openModal('设成不参与提交', c.path);
    var body = box.__body;
    body.appendChild(el('div', 'g-modal-sub', '命中后这个文件照样列出来（置灰 + ⊘），但不进提交。选一种粒度：'));
    var opts = el('div', 'g-mopts');
    var gname = 'g-sk-' + Math.random().toString(36).slice(2, 8);
    function opt(label, rule, desc, checked) {
      var row = el('label', 'g-opt');
      var radio = document.createElement('input');
      radio.type = 'radio'; radio.name = gname; radio.checked = !!checked;
      row.appendChild(radio);
      row.appendChild(el('span', 'g-opt-t', label));
      row.appendChild(el('span', 'g-opt-d', desc));
      row.title = label + '：' + desc;
      row.addEventListener('click', function () { radio.checked = true; });
      opts.appendChild(row);
      return radio;
    }
    var r1 = opt('仅这个文件', c.path, '规则：' + c.path, true);
    var r2 = bits.dir ? opt('整个目录', bits.dir, '规则：' + bits.dir + '（连以后新加的文件一起挡住）', false) : null;
    if (!bits.dir) opts.appendChild(el('div', 'g-modal-hint', '这个文件在仓库根目录，没有上级目录可选。'));
    body.appendChild(opts);
    var foot = el('div', 'g-modal-f');
    var no = el('button', 'g-btn', '取消'); no.addEventListener('click', closeModal);
    var ok = el('button', 'g-btn g-primary', '确定');
    ok.addEventListener('click', function () {
      var rule = (r2 && !r1.checked) ? bits.dir : c.path;
      closeModal();
      addRule(rule);
    });
    foot.appendChild(no); foot.appendChild(ok);
    box.appendChild(foot);
  }
  // 移动文件：单选目标组 + 新建并移动（不再在平铺菜单里堆十几个组名）
  function moveModal(paths, wholeGroup) {
    paths = (paths || []).filter(function (p) { return typeof p === 'string' && p; });
    if (!paths.length) { tip('没有可移动的文件', true); return; }
    var sub = wholeGroup
      ? ('把这一组 ' + paths.length + ' 个文件一起换到：')
      : ((paths.length > 1 ? '把勾选的 ' : '把「') + (paths.length > 1 ? paths.length + ' 个文件' : pathBits(paths[0]).name) + '移动到：');
    var box = openModal('移动到变更单', sub);
    var body = box.__body;
    var opts = el('div', 'g-mopts');
    var gname = 'g-mv-' + Math.random().toString(36).slice(2, 8);
    var radios = [];
    function opt(label, id, desc, checked) {
      var row = el('label', 'g-opt');
      var radio = document.createElement('input');
      radio.type = 'radio'; radio.name = gname; radio.setAttribute('data-id', id); radio.checked = !!checked;
      row.appendChild(radio);
      row.appendChild(el('span', 'g-opt-t', label));
      row.appendChild(el('span', 'g-opt-d', desc));
      row.addEventListener('click', function () { radio.checked = true; });
      opts.appendChild(row);
      radios.push(radio);
      return radio;
    }
    var allDefault = paths.every(function (p) { return !listOfPath(p); });
    var firstList = cfg.lists[0] || null;
    opt('未归组', 'default', '从变更单移出', !allDefault);
    cfg.lists.forEach(function (l) {
      opt(l.name, l.id, countOfList(l) + ' 个文件', allDefault && firstList && firstList.id === l.id);
    });
    var oNew = opt('新建变更单…', 'new', '先起个名字，再移进去', !cfg.lists.length && allDefault);
    body.appendChild(opts);
    var ni = document.createElement('input');
    ni.className = 'g-modal-in';
    ni.placeholder = '新建的名字（在这里打字会自动选中「新建变更单」）';
    ni.spellcheck = false;
    ni.addEventListener('input', function () { if (ni.value.trim()) oNew.checked = true; });
    body.appendChild(ni);
    if (wholeGroup) body.appendChild(el('div', 'g-modal-hint', '只有还在改动里的文件会被移动；已经提交掉的老路径会自动收口。'));
    var foot = el('div', 'g-modal-f');
    var no = el('button', 'g-btn', '取消'); no.addEventListener('click', closeModal);
    var ok = el('button', 'g-btn g-primary', '移动');
    ok.addEventListener('click', function () {
      var sel = null;
      for (var i = 0; i < radios.length; i++) if (radios[i].checked) { sel = radios[i]; break; }
      if (!sel) { tip('先选一个目标', true); return; }
      var id = sel.getAttribute('data-id');
      if (id === 'new') {
        var name = cleanName(ni.value);
        if (!name) { tip('新建要先起个名字', true); ni.focus(); return; }
        id = newList(name);
        if (!id) return;
      }
      closeModal();
      movePaths(paths, id);
      tip('已移动到「' + (id === 'default' ? '未归组' : (findList(id) ? findList(id).name : '目标组')) + '」');
    });
    foot.appendChild(no); foot.appendChild(ok);
    box.appendChild(foot);
  }
  function movePaths(paths, id) {
    var want = findList(id);
    paths.forEach(function (p) {
      cfg.lists.forEach(function (l) { l.files = l.files.filter(function (x) { return x !== p; }); });
      if (want && want.files.indexOf(p) < 0) want.files.push(p);
    });
    saveCfg();
    if (data && data.ok) renderChanges();
  }

  // 输入名字：卡片式，不再往面板底部塞一条绝对定位的小输入框
  function askName(title, initial, onOk) {
    var box = openModal(title);
    var body = box.__body;
    var inp = document.createElement('input');
    inp.className = 'g-modal-in';
    inp.value = String(initial || '');
    inp.spellcheck = false;
    inp.placeholder = '最多 24 个字';
    body.appendChild(inp);
    var done = function () {
      var v = cleanName(inp.value);
      if (!v) { tip('名字不能为空', true); inp.focus(); return; }
      closeModal();
      onOk(v);
    };
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.keyCode === 13) { e.preventDefault(); done(); }
    });
    var foot = el('div', 'g-modal-f');
    var no = el('button', 'g-btn', '取消');
    no.addEventListener('click', closeModal);
    var ok = el('button', 'g-btn g-primary', '确定');
    ok.addEventListener('click', done);
    foot.appendChild(no); foot.appendChild(ok);
    box.appendChild(foot);
    setTimeout(function () { try { inp.focus(); inp.select(); } catch (e) { wbWarn(e); } }, 0);
  }

  async function switchTo(name, isRemote, force) {
    var a = api();
    if (!a || !a.switch) { msg('这次启动的界面还没有切分支能力 ⇒ 重启一次工作台'); return; }
    if (busy) return;
    busy = true; closePop();
    msg('切换中：' + name + ' …');
    var r = null;
    try { r = await a.switch(repo, name, { force: !!force }); } catch (e) { r = { ok: false, err: String((e && e.message) || e) }; }
    busy = false;
    if (r && r.ok) { await load(); msg('已切到 ' + r.branch + (r.fromRemote ? '（新建跟踪分支）' : '') + '；壳代码变了要重启工作台'); }
    else if (r && r.code === 'dirty') { askDirty(name, r.dirty, isRemote); }
    else { await load(); msg('✗ ' + ((r && r.err) || '切换失败')); }
  }

  function askDirty(name, n, isRemote) {
    var box = el('div', 'g-ask');
    box.appendChild(el('span', 'g-ask-t', '工作区有 ' + n + ' 处未提交改动，仍要切到 ' + name + '？'));
    var yes = el('button', 'g-btn', '仍然切换');
    var no = el('button', 'g-btn', '取消');
    yes.addEventListener('click', function () { box.remove(); switchTo(name, isRemote, true); });
    no.addEventListener('click', function () { box.remove(); });
    box.appendChild(yes); box.appendChild(no);
    wrap.appendChild(box);
  }

  async function doFetch() {
    var a = api();
    if (!a || !a.fetch) { tip('这次启动的界面还没有 fetch 能力 ⇒ 重启一次工作台', true); return; }
    if (busy) { busyHint(); return; }
    busy = true;
    closePop();
    beginRun(btnFetch, '获取', '开始获取：只取远程引用，不动工作区与本地分支（可能要几十秒）…');
    var r = null;
    try { r = await a.fetch(repo); } catch (e) { r = { ok: false, err: String((e && e.message) || e) }; }
    busy = false;
    endRun();
    await load();                       // 取完立刻重读：工具栏 ↑/↓ 与分支列表一起变
    if (r && r.ok) {
      var n = Number(r.behind || 0) || (r.incoming || []).length;   // 条数以 behind 为准（incoming 只列最近 20 条）
      if (n) tip('已获取 ' + (r.remote || '远程') + '：' + n + ' 条新提交，本地落后 ' + n + ' 条（点「更新」拉下来）', false, 5000);
      else tip('已获取 ' + (r.remote || '远程') + '：没有新提交（远程与你一致）', false, 5000);
    } else {
      tip('✗ ' + ((r && r.err) || 'fetch 失败'), true);
    }
  }

  /* ---------- 自动刷新 ---------- */
  // 1. 指纹：只看 .git 里几个「一动就说明版本库变了」的文件，避免每 2 秒拉起 5~6 个 git 进程（Windows 上每次约 100ms）。
  //    .git/logs/HEAD 最灵：提交、切分支、reset、merge、rebase 都会往它追加一行；index 管暂存；FETCH_HEAD 管 fetch。
  //    当前分支的 ref 与 upstream 的 remote-tracking ref 也一起看，push/切分支后不用等慢轮询。
  function stampFiles() {
    var g = String(repo).replace(/[\\/]+$/, '') + '/.git';
    var b = String((data && (data.current || data.branch)) || '');
    var up = String((data && data.upstream) || '');
    var f = [g + '/logs/HEAD', g + '/index', g + '/FETCH_HEAD', g + '/packed-refs', g + '/HEAD'];
    if (b && b !== 'HEAD') f.push(g + '/refs/heads/' + b);
    if (up) { f.push(g + '/refs/remotes/' + up); f.push(g + '/logs/refs/remotes/' + up); }
    return f;
  }
  // 2. 读指纹：并行 stat，任何一项读不到就记 '-'（仓库刚被删/换盘也不会把刷新拖死）
  function readStamp() {
    var F = window.app && window.app.file;
    if (!F || !F.stat) return Promise.resolve('');
    return Promise.all(stampFiles().map(function (p) {
      return Promise.resolve(F.stat(p)).then(function (st) {
        return p + ':' + (st && st.exists ? (st.mtime + '.' + st.size) : '-');
      }, function () { return p + ':-'; });
    })).then(function (rows) { return rows.join('|'); });
  }
  // 3. 内容签名：真正决定「界面要不要重画」的是分支 / 变更 / 提交 / ahead·behind，不是 mtime
  function sigOf(r) {
    if (!r || !r.ok) return 'err:' + ((r && r.err) || '');
    var ch = (r.changes || []).map(function (c) { return c.code + ' ' + c.path; }).join('\n');
    var cm = (r.commits || []).map(function (c) { return (c.full || c.hash) + ' ' + c.date + ' ' + c.subject; }).join('\n');
    var bl = ((r.branches && r.branches.local) || []).map(function (b) {
      return [b.name, b.upstream, b.ahead, b.behind, b.subject].join('~');
    }).join('\n');
    var br = ((r.branches && r.branches.remote) || []).map(function (b) { return b.name + '~' + (b.subject || ''); }).join('\n');
    var mg = (r.merge && r.merge.active) ? ((r.merge.kind || 'merge') + ':' + (r.merge.files || []).map(function (f) { return f.path; }).join(',')) : '';
    return [r.ok, r.current, r.branch, r.upstream, r.ahead, r.behind, r.diffStat || '', ch, cm, bl, br, mg].join('\u0001');
  }
  // 4. 用户正在输入提交信息 / 过滤词时先不动界面：重画会把 textarea 重建，光标和焦点会丢
  function typingInPanel() {
    var ae = document.activeElement;
    if (!ae) return false;
    var tag = String(ae.tagName || '').toUpperCase();
    if (tag !== 'INPUT' && tag !== 'TEXTAREA') return false;
    return wrap.contains(ae);
  }
  // 5. 重画当前页签并接回滚动位置（勾选 / 草稿 / 选中提交都是变量，重画本身不会丢）
  function rerenderPane() {
    if (!data || !data.ok) return;
    if (tab === 'changes') {
      var s1 = chScroll.scrollTop;
      renderChanges();
      chScroll.scrollTop = s1;
    } else {
      var s2 = paneLog.scrollTop;
      renderLog();
      paneLog.scrollTop = s2;
    }
  }
  // 6. 读一次 git：内容没变就只更新签名、不动 DOM（mtime 变了但数据一样的情况很常见，比如只是 git 碰了下 index）
  //    返回 true = 这一份可以用（含「读了但内容没变」）；false = 读失败，调用方别把指纹记为已消费，下一拍还要再试。
  async function pullPanel() {
    var a = api();
    if (!a || !a.panel) return true;
    var ep = repoEpoch;
    var r = null;
    try { r = await a.panel(repo); } catch (e) { wbWarn(e); return false; }
    if (dead || ep !== repoEpoch) return 'skip';   // 读到一半切了仓库：这一拍作废，别把旧仓库的改动画上去
    // 读的这 200~300ms 里用户可能已经开始提交、或者点进提交框/分支下拉 ⇒ 这一拍作废（不重画），
    // 但**不能消费指纹**：返回 'skip' 让 liveTick 下一拍再试；以前返回 true 会把指纹吃掉，
    // 用户一直在提交框里打字时，拉取/切分支后的新状态就再也刷不出来（宿主「拉完不更新」的一半原因）。
    if (busy || committing || picker || menuOpen || curModal || draggingPath || typingInPanel()) return 'skip';
    var sig = sigOf(r);
    if (sig === liveSig) { liveSig = sig; return true; }
    liveSig = sig;
    if (!r || !r.ok) return false;    // 读失败（比如外部正在 commit、index.lock）保留上一份可用数据，下一拍重试
    if (!r.changes) r.changes = [];
    if (!r.commits) r.commits = [];
    if (r.merge && r.merge.active) pullConflict = null;   // 已经进入合并现场 ⇒ 预检卡片让位给解决卡片
    var oldHead = (data && data.ok && data.commits && data.commits[0]) ? data.commits[0].hash : '';
    data = r;
    paintHead(r);
    tabChanges.textContent = '变更' + (r.changes.length ? ' ' + r.changes.length : '');
    tabLog.textContent = '历史' + (r.commits.length ? ' ' + r.commits.length : '');
    // 勾选状态按新路径表收口：消失的文件丢掉，新出现的文件默认不勾（picked 只记「手动勾上」的路径）
    var keep = {};
    r.changes.forEach(function (c) { if (picked[c.path] === true) keep[c.path] = true; });
    picked = keep;
    // 变更单归属也按新路径表收口（提交掉的、revert 掉的路径不再挂着）
    pruneLists(r.changes);
    // 原来选中的就是最新一条 ⇒ 新提交上来后跟到新的最新一条；选中老提交则原地不动（别抢用户正在看的东西）
    var newHead = (r.commits[0] && r.commits[0].hash) || '';
    if (oldHead && sel === oldHead && newHead && newHead !== oldHead) sel = newHead;
    var cur = r.current || r.branch || '';
    if (viewRev && viewRev === cur) { viewRev = ''; logData = null; }
    // 正在看别的分支 ⇒ 那份历史也重读（历史页签没显示时只更新 logData，切回去就是新的）
    if (viewRev) await refreshLog();
    if (tab === 'changes') rerenderPane();
    else if (!viewRev) rerenderPane();
    return true;
  }
  // 7. 一拍：面板可见、窗口在前台、没有正在跑的 git 操作、没有开着菜单/分支下拉、没在打字，才去读
  async function liveTick(force) {
    if (dead || liveBusy) return;
    if (!repo) return;
    if (!data) return;                 // 首次读取还没回来：等它，别发两份 git
    if (document.hidden) return;
    if (busy || committing) return;
    if (picker || menuOpen || curModal || draggingPath) return;
    if (!wrap.getClientRects().length) return;   // 面板被收起 / 不在当前页签：不读
    if (typingInPanel()) return;
    var a = api();
    if (!a || !a.panel) return;
    liveBusy = true;
    try {
      var st = force ? '' : await readStamp();
      if (!force && st && st === gitStamp) return;
      var ok = await pullPanel();
      if (st && ok === true) gitStamp = st;   // 只有真读成才消费指纹；跳过/失败下一拍重试
    } catch (e) { wbWarn(e); } finally { liveBusy = false; }
  }

  /* ---------- 主流程 ---------- */
  // opts.silent = 静默重读：不写「读取中…」、不清空旧列表，数据回来一次性原地替换。
  //   提交成功后走这条路（见 doCommit）：清屏再等 IPC 会让面板空一下，就是宿主说的「闪一下」。
  async function load(opts) {
    var silent = !!(opts && opts.silent);
    if (dead) return;
    if (!cfgLoaded) await loadCfg();      // 变更单 / 不参与提交的配置要先就位，第一屏才不会闪一下「全部」
    closeMenu();               // 重载后旧菜单锚点已经过时，先关掉
    var a = api();
    if (!silent) {
      chScroll.innerHTML = '';
      chDock.innerHTML = '';
      paneLog.innerHTML = '';
    }
    if (!a) {
      chScroll.innerHTML = '';
      chScroll.appendChild(el('div', 'g-empty', '这次启动的界面还没有 git 能力（主进程 / 预加载是旧的）⇒ 重启一次工作台即可。'));
      return;
    }
    if (!repo) {
      chScroll.innerHTML = '';
      chScroll.appendChild(el('div', 'g-empty', '这块面板还没跟项目：到 工作台控制台 → 功能台 → 项目 接入一个目录，或在对话窗口左侧切到该项目的会话，Git 会跟着项目根走。'));
      return;
    }
    if (!silent) chScroll.appendChild(el('div', 'g-empty', '读取中…'));
    var ep = repoEpoch;
    var r = null;
    try { r = await a.panel(repo); } catch (e) { r = { ok: false, err: String((e && e.message) || e) }; }
    if (dead || ep !== repoEpoch) return;    // 读完之前切了项目：这份是旧仓库的，丢掉
    data = r;
    chScroll.innerHTML = '';
    chDock.innerHTML = '';
    commitUI = null;            // 旧提交框随 innerHTML 一起没了
    if (!r || !r.ok) {
      brName.textContent = '⎇ …'; brTrack.textContent = '';
      chScroll.appendChild(el('div', 'g-empty', '✗ ' + ((r && r.err) || '读取失败')));
      return;
    }
    paintHead(r);
    if (r.merge && r.merge.active) pullConflict = null;    // 冲突现场优先，预检卡片收起
    tabChanges.textContent = '变更' + (r.changes.length ? ' ' + r.changes.length : '');
    tabLog.textContent = '历史' + (r.commits.length ? ' ' + r.commits.length : '');
    // 手动刷新也按新路径表收口勾选（消失的文件不要留一个「已勾」的幽灵）
    var keep = {};
    (r.changes || []).forEach(function (c) { if (picked[c.path] === true) keep[c.path] = true; });
    picked = keep;
    liveSig = sigOf(r);        // 手动刷新/操作后的这一份就是新基线，下一拍不会白重画一次
    gitStamp = '';             // 指纹清空：下一次 liveTick 必读一次，拉取/提交后不会停在旧画面
    pruneLists(r.changes);
    if (tab === 'changes') renderChanges(); else renderLog();
  }

  function setTab(t) {
    tab = t;
    closeMenu();
    closePop();
    closeModal();
    tabChanges.classList.toggle('is-on', t === 'changes');
    tabLog.classList.toggle('is-on', t === 'log');
    // 变更页是「上滚下固定」的两段盒子（见 paneChanges 旁注释），显示时要还成 flex，别写成 block
    paneChanges.style.display = t === 'changes' ? 'flex' : 'none';
    paneLog.style.display = t === 'log' ? 'block' : 'none';
    if (!data || !data.ok) return;
    if (t === 'changes') renderChanges(); else renderLog();
  }

  btnRefresh.addEventListener('click', function () { closePop(); load(); });
  repoBtn.addEventListener('click', function (e) {
    e.stopPropagation();
    if (!project) return;
    if (!(project.gitRepos || []).length) { tip('项目「' + project.name + '」根下没有 .git：先把子仓加进项目，或改项目路径', true, 8000); return; }
    openRepoPop();
  });
  btnBranch.addEventListener('click', function (e) { e.stopPropagation(); openPop(); });
  btnUpdate.addEventListener('click', function () { doPull('merge'); });
  btnFetch.addEventListener('click', doFetch);
  tabChanges.addEventListener('click', function () { setTab('changes'); });
  tabLog.addEventListener('click', function () { setTab('log'); });
  filter.addEventListener('input', function () { if (tab === 'log') renderLog(); });
  var onDocDown = function (e) {
    if (!picker) return;
    if (pop.contains(e.target) || e.target === popBtn) return;
    // 弹层 / 卡片里的小输入不算「点外面」
    if (e.target && e.target.closest && (e.target.closest('.g-ask') || e.target.closest('.g-modal') || e.target.closest('.g-mask'))) return;
    closePop();
  };
  document.addEventListener('mousedown', onDocDown);
  // 面板里一滚，scope 下拉的锚点就跑了 ⇒ 直接收起（滚在弹层自己里面不算）
  var popOut = function (e) {
    if (!picker || curModal) return;
    if (pop.contains(e.target) || e.target === popBtn) return;
    closePop();
  };
  document.addEventListener('scroll', popOut, true);

  // 右键菜单的关闭：一律挂 document 的**捕获阶段** —— 面板里任何控件（按钮、滚动条、文本框）
  // 都没法用 stopPropagation 把事件拦在前面；以前只靠“点菜单项才关”，所以菜单会一直挂在那儿。
  //   1. 菜单外按下（左键或右键）就关
  //   2. 菜单外右键先关、再由目标行开自己的菜单（不然两个位置各挂一个）
  //   3. Esc / 滚轮 / 滚动 / 窗口失焦 / 窗口尺寸变化 ⇒ 关（fixed 定位的菜单锚点一动就没意义了）
  var menuOut = function (e) {
    if (menuOpen && !menu.contains(e.target)) closeMenu();
  };
  var menuKey = function (e) {
    if (e.key !== 'Escape' && e.keyCode !== 27) return;
    if (curModal) { closeModal(); return; }   // 卡片层优先：Esc 先关最上面那一层
    closeMenu();
    closePop();
  };
  document.addEventListener('mousedown', menuOut, true);
  document.addEventListener('contextmenu', menuOut, true);
  document.addEventListener('wheel', menuOut, { capture: true, passive: true });
  document.addEventListener('scroll', menuOut, true);
  document.addEventListener('keydown', menuKey, true);
  // F4 = 定位到历史详情里选中的文件并查看内容（先单击选中，再 F4）。只在「历史」页签、且不在输入框里时响应。
  var onF4 = function (e) {
    if (dead || tab !== 'log') return;
    if (e.key !== 'F4') return;
    var tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.target && e.target.isContentEditable) return;
    if (!body.getClientRects().length) return;      // 面板被收起 / 切走时不响应
    if (!detailSel) { msg('先在右侧文件树里单击选中一个文件，再按 F4 定位查看'); return; }
    var hit = ((detail && detail.files) || []).filter(function (x) { return x.path === detailSel; })[0];
    if (!hit) { msg('选中的文件不在当前这次提交里（换提交后请重新选中）'); return; }
    e.preventDefault();
    openWorkFile(detailSel);
  };
  document.addEventListener('keydown', onF4, true);
  window.addEventListener('blur', closeMenu);
  window.addEventListener('resize', closeMenu);
  // 预览/AI 面板是 <webview>，点它们时 mouse 事件到不了本文档 ⇒ 上面几条都收不到。
  // 补一条：鼠标离开整个 Git 面板（菜单本身是它的子节点，停在菜单上不算离开）就收起。
  var leaveTimer = 0;
  var onWrapLeave = function () {
    if (!menuOpen) return;
    if (leaveTimer) clearTimeout(leaveTimer);
    leaveTimer = setTimeout(function () { leaveTimer = 0; closeMenu(); }, 220);
  };
  var onWrapEnter = function () { if (leaveTimer) { clearTimeout(leaveTimer); leaveTimer = 0; } };
  wrap.addEventListener('mouseleave', onWrapLeave);
  wrap.addEventListener('mouseenter', onWrapEnter);

  // 空白处 / 变更列表 / 工具栏右键 = 仓库级菜单（提交行、分支行各自 e.stopPropagation 拦在前面）
  var onRepoMenu = function (e) {
    if (curModal) return;                 // 卡片打开时别在后面再叠一个仓库菜单
    var tag = (e.target && e.target.tagName) || '';
    // 输入框/文本域保留系统自己的右键编辑菜单，别拿面板菜单盖掉粘贴
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (e.defaultPrevented || menu.contains(e.target) || pop.contains(e.target)) return;
    e.preventDefault();
    openRepoMenu(e.clientX, e.clientY);
  };
  wrap.addEventListener('contextmenu', onRepoMenu);

  // 自动刷新：2 秒一拍「指纹比对」（只有 .git 动了才真跑 git），20 秒一次全量读（兜工作区改动与相对时间）。
  //   窗口切回来（focus / visibilitychange）立刻补一拍；切走时 liveTick 里的 document.hidden 会挡住。
  //   场景销毁时在 cleanup 里清掉定时器与监听（check-gui 第 4 项：有 setInterval 就必须返回 cleanup）。
  var onFocusLive = function () { liveTick(true); };
  var onVisLive = function () { if (!document.hidden) liveTick(true); };
  window.addEventListener('focus', onFocusLive);
  document.addEventListener('visibilitychange', onVisLive);
  // 预览面板保存了文件 ⇒ 立刻重读（2026-12-01）：
  //   2 秒那拍只比对 .git 指纹，改工作区里的文件它看不见；不接这个事件，用户要等 20 秒的全量读。
  //   只认落在本仓库里的路径；gitStamp 清空 ⇒ 这一拍即使被别的操作挡住，2 秒后的下一拍也会真读。
  var saveTimer = 0;
  var onFileSaved = function (ev) {
    if (dead || !repo) return;
    var p = ev && ev.detail && ev.detail.path;
    if (!p) return;
    var nr = function (x) { return String(x || '').replace(/[\\/]+/g, '\\').replace(/\\+$/, '').toLowerCase(); };
    if (nr(p).indexOf(nr(repo) + '\\') !== 0) return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      saveTimer = 0;
      if (dead) return;
      gitStamp = '';
      liveTick(true);
    }, 120);
  };
  window.addEventListener('wb:file-saved', onFileSaved);
  liveTimer = setInterval(function () { if (!dead) liveTick(false); }, 2000);
  slowTimer = setInterval(function () { if (!dead) liveTick(true); }, 20000);

  // 预览面板里的合并编辑器「保存并标记已解决」之后调这个：立刻重读，不用等 2 秒的自动刷新
  function extReload() { if (!dead) load(); }
  window.__kunGitReload = extReload;
  // 2026-12-01：宿主在「引擎左侧切了会话」时要能把 Git 面板换到那个会话的项目根 ——
  //   重挂整场景会丢 AI 面板的聊天滚动，所以这里只换仓库、原地重读（不重建面板）。
  var gitUid = String((meta && meta.id) || '');
  function setRepo(p) {
    var next = String(p || '').trim();
    if (dead || !next || repoKey(next) === repoKey(repo)) return false;
    // 1. 旧仓库还没落盘的草稿 / 变更单 / 不提交规则先写回旧桶 —— 切完 repo 变量，cfg 就换成新仓库的了，
    //    不先存就会把旧仓库的变更单带进新仓库（2026-12-02「切项目后所有变更单都一样」就是这么来的）
    if (draftTimer) { clearTimeout(draftTimer); draftTimer = 0; }
    stashDraft();
    if (cfgTimer) { clearTimeout(cfgTimer); cfgTimer = 0; }
    flushCfg();
    // 2. 换仓库：新仓库的变更单 / 不提交 / 草稿 / 勾选 / 折叠 / 选中提交全部清掉，由 loadCfg 按它的桶重读
    repo = next;
    repoEpoch += 1;
    cfgLoaded = false;
    cfgRepoKey = '';
    cfgAll = { v: 1, repos: {} };
    cfg = { lists: [], active: 'all', exclude: [], drafts: { all: '', default: '' } };
    draftMsg = '';
    picked = {};
    collapsed = {};
    sel = '';
    detail = null;
    detailSel = '';
    detailSelHash = '';
    pullConflict = null;
    viewRev = '';
    logData = null;
    data = null;
    gitStamp = '';
    liveSig = '';
    closeMenu();
    closePop();
    closeModal();
    // 面板重建 / 重挂时按 meta 重画 ⇒ 内存里的 meta 跟着换，否则点 ⟳ 又回旧仓库
    try { if (meta) meta.repo = next; } catch (e) { wbWarn(e); }
    load();
    loadProject();
    return true;
  }
  window.__kunGit = window.__kunGit || {};
  window.__kunGit[gitUid] = { setRepo: setRepo, refreshProject: loadProject };

  load();
  loadProject();
  return function () {
    dead = true;
    if (window.__kunGitReload === extReload) { try { delete window.__kunGitReload; } catch (e) { window.__kunGitReload = null; } }
    if (liveTimer) { clearInterval(liveTimer); liveTimer = 0; }
    if (slowTimer) { clearInterval(slowTimer); slowTimer = 0; }
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = 0; }
    window.removeEventListener('wb:file-saved', onFileSaved);
    // 进行中的「更新 / 获取」计时器也要停：场景切走后面板已经销毁，秒数没人看（别让 timer 泄漏）
    if (runTask && runTask.timer) { clearInterval(runTask.timer); runTask.timer = 0; }
    runTask = null;
    // 还有没落盘的变更单配置 ⇒ 卸载前补写一次（别让刚改的名字 / 规则 / 草稿丢掉）
    if (draftTimer) { clearTimeout(draftTimer); draftTimer = 0; }
    stashDraft();
    if (cfgTimer) { clearTimeout(cfgTimer); cfgTimer = 0; flushCfg(); }
    window.removeEventListener('focus', onFocusLive);
    document.removeEventListener('visibilitychange', onVisLive);
    closeMenu();
    closePop();
    closeModal();
    document.removeEventListener('mousedown', onDocDown);
    document.removeEventListener('scroll', popOut, true);
    document.removeEventListener('mousedown', menuOut, true);
    document.removeEventListener('contextmenu', menuOut, true);
    document.removeEventListener('wheel', menuOut, { capture: true });
    document.removeEventListener('scroll', menuOut, true);
    document.removeEventListener('keydown', menuKey, true);
    document.removeEventListener('keydown', onF4, true);
    window.removeEventListener('blur', closeMenu);
    window.removeEventListener('resize', closeMenu);
    wrap.removeEventListener('mouseleave', onWrapLeave);
    wrap.removeEventListener('mouseenter', onWrapEnter);
    if (leaveTimer) clearTimeout(leaveTimer);
    wrap.removeEventListener('contextmenu', onRepoMenu);
  };
};
