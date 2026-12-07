// 渲染分区 · dev-shared（2026-12-07 · 超线拆分）
//
// 本组面板：无（项目下拉 / 会话列表共享 helper）
// 从 renderers-dev.js 整段切出，块内实现一行未改；加载顺序见 index.html。
//
/* global el, panelPartition, renderers, soloHarnessPartition, wbWarn */
// 渲染分区 · dev（从 renderers.js 拆出 · 2026-11-27 · M2）
//
// 本组面板：radar · harness · code-urls · dispatch-board
// 为什么按领域一个文件：renderers.js 已 2.9 万行，改一个面板就是一整文件 diff；
//   同领域的面板一起改、一起 review、一起回滚，比一个类型一个碎文件好找。
//
// ⚠ 本文件**不声明** var renderers = {}（那是 renderers.js 的活），只往上面挂 type；
// ⚠ 顶层声明一律 function，不用 const/let —— ⟳ 会带时间戳重复加载本文件，重复声明会直接报错；
// ⚠ 加载顺序：renderers.js 在前（建对象 + 共享 helper），本文件在后（挂 type）。
//
/* global HARNESS_WIDE_CSS, HARNESS_WIDE_PIN_JS, el, panelPartition, renderers, soloHarnessPartition, wbWarn */

// ============ 程序开发 · 项目下拉（2026-11-11）============
// 2026-12-01 状态：**默认不再挂**。用户口径「对话窗口自己就能切目录（引擎原生工作区选择），
//   壳再做一个项目按钮是重复入口」。面板 json 里写 `projectSwitch: true` 才会挂回来；
//   「接入新项目」已收到 工作台控制台 → 功能台 → 项目 组。
// 原设计意图（留档）：
// 为什么需要它：AI 面板钉死一条会话（= 一个项目），面板里又把引擎侧栏藏了 ⇒ 换项目在界面上没有任何入口。
// 实现要点（第二版）：**不用原生 <select>**。原生下拉是系统弹窗，紧挨着一个 <webview>，切换项目后
//   guest 抢焦点会把弹窗顶掉，表现为"点了下拉一闪就没了"（用户实测）。现在改成自绘菜单：挂在 body 上、
//   position:fixed（和弹窗同一层），焦点怎么变都不影响它。菜单只递选择，写盘与判断都在主进程。
var projectSwitchNotice = '';
var mountProjectSwitch = function (meta, acts) {
  var api = window.app || {};
  if (typeof api.sceneProjects !== 'function') {
    acts.insertBefore(el('span', 'ai-project-msg', '项目切换：需重启工作台（主进程未更新）'), acts.firstChild);
    return null;
  }
  var btn = el('button', 'ai-project-btn', '项目 ▾');
  btn.type = 'button';
  btn.title = '切换项目：只换「当前项目」定位（pinTarget），Git 仓库跟着换；会话不变 —— 人格、工位卡、记忆都还在';
  btn.disabled = true;
  acts.insertBefore(btn, acts.firstChild);
  var note = el('span', 'ai-project-msg', '');
  acts.appendChild(note);
  var noteTimer = null;
  var say = function (text, bad) {
    note.textContent = text || '';
    note.title = text || '';
    note.classList.toggle('bad', !!bad);
    if (noteTimer) { clearTimeout(noteTimer); noteTimer = null; }
    if (text && !bad) noteTimer = setTimeout(function () { note.textContent = ''; }, 8000);
  };
  if (projectSwitchNotice) { say(projectSwitchNotice, true); projectSwitchNotice = ''; }

  // 菜单挂在 body 上（不放面板里）：面板的 overflow / 层叠与 <webview> 都裁不到它
  var menu = el('div', 'ai-project-menu');
  menu.setAttribute('role', 'menu');
  menu.style.display = 'none';
  document.body.appendChild(menu);
  var projects = [];
  var open = false;

  var place = function () {
    var r = btn.getBoundingClientRect();
    var w = Math.max(220, Math.min(380, Math.round(r.width) + 180));
    menu.style.left = Math.round(Math.max(6, Math.min(r.left, window.innerWidth - w - 8))) + 'px';
    menu.style.top = Math.round(r.bottom + 4) + 'px';
    menu.style.minWidth = w + 'px';
  };
  var close = function () {
    if (!open) return;
    open = false;
    menu.style.display = 'none';
    form = null;   // 关菜单就退出编辑态：下次打开回到列表，不留半个表单
    confirmDrop = 0;
    if (dropTimer) { clearTimeout(dropTimer); dropTimer = null; }
  };
  var showMenu = function () {
    if (open) { close(); return; }
    place();
    menu.style.display = '';
    open = true;
  };
  var onDocDown = function (ev) {
    if (!open) return;
    if (menu.contains(ev.target) || btn.contains(ev.target)) return;
    close();
  };
  var onKey = function (ev) { if (ev.key === 'Escape') close(); };
  document.addEventListener('pointerdown', onDocDown, true);
  document.addEventListener('keydown', onKey, true);

  var scene = meta.scenario;
  var confirmDrop = 0;      // 取消登记：第一次点只亮红字，6 秒内再点才真做（两步确认）
  var dropTimer = null;
  var form = null;          // 正在编辑的项目表单（null = 列表态）

  var input = function (value, ph) {
    var i = el('input', 'ai-project-input');
    i.type = 'text';
    i.value = value == null ? '' : String(value);
    if (ph) i.placeholder = ph;
    return i;
  };
  var field = function (label, node) {
    var row = el('label', 'ai-project-field');
    row.appendChild(el('span', 'ai-project-label', label));
    row.appendChild(node);
    return row;
  };

  var render = function () {
    if (form) return renderForm();
    menu.innerHTML = '';
    projects.forEach(function (p) {
      var row = el('div', 'ai-project-row');
      var it = el('button', 'ai-project-item' + (p.current ? ' cur' : ''));
      it.type = 'button';
      var line = el('span', 'ai-project-line');
      line.appendChild(el('span', 'ai-project-name', (p.current ? '✓ ' : '') + p.name));
      var tag = p.registered ? '' : (p.hasSession ? '未登记' : '未接入');
      if (tag) line.appendChild(el('span', 'ai-project-tag', tag));
      it.appendChild(line);
      it.appendChild(el('span', 'ai-project-path', p.root));
      it.title = p.root + (p.sessionTitle ? '\n会话：' + p.sessionTitle + (p.current ? '' : '（历史会话，只作显示；选中不会切过去）') : '\n没有独立会话（不影响切换）');
      it.addEventListener('click', function (ev) { ev.stopPropagation(); close(); run(p.root); });
      row.appendChild(it);
      // 管理入口常驻（不是 hover 才出现）：改名 / 别名 / 路径 / 取消登记都从这里进
      if (p.registered && typeof api.sceneProjectSave === 'function') {
        var more = el('button', 'ai-project-more', '⋯');
        more.type = 'button';
        more.title = '管理「' + p.name + '」：改名 / 别名 / 路径 / 归属 / 取消登记';
        more.addEventListener('click', function (ev) { ev.stopPropagation(); openEdit(p); });
        row.appendChild(more);
      }
      menu.appendChild(row);
    });
    if (!projects.length) menu.appendChild(el('div', 'ai-project-empty', '还没有可切换的项目'));
    var add = el('button', 'ai-project-item add');
    add.type = 'button';
    var al = el('span', 'ai-project-line');
    al.appendChild(el('span', 'ai-project-name', '＋ 接入新项目…'));
    add.appendChild(al);
    add.appendChild(el('span', 'ai-project-path', '选一个目录，走 attach-project.mjs'));
    add.addEventListener('click', function (ev) { ev.stopPropagation(); close(); run('__add__'); });
    menu.appendChild(add);
    if (typeof api.sceneProjectSave !== 'function') {
      menu.appendChild(el('div', 'ai-project-empty', '改名 / 取消登记：需重启工作台（主进程未更新）'));
    }
  };

  // ---- 管理：就地表单（不弹新窗口，菜单本身就是那一层）----
  var openEdit = function (p) {
    form = { root: p.root, name: p.name, project: p };
    confirmDrop = 0;
    renderForm();
  };

  var renderForm = function () {
    var st = form;
    if (!st) return;
    var p = st.project;
    menu.innerHTML = '';
    var box = el('div', 'ai-project-form');
    box.appendChild(el('div', 'ai-project-form-title', '管理项目'));

    var nameInp = input(p.name, '项目名');
    var aliasInp = input((p.aliases || []).join('，'), '别名，逗号分隔（可空）');
    var pathInp = input(p.root, '项目根目录');
    var ownerInp = input(p.owner || '', '归属场景（空 = 不挑场景）');
    box.appendChild(field('名称', nameInp));
    box.appendChild(field('别名', aliasInp));
    box.appendChild(field('路径', pathInp));
    box.appendChild(field('归属', ownerInp));
    box.appendChild(el('div', 'ai-project-hint', '改名会同步场景里的 pinTarget 和项目记忆文件名；取消登记只删登记，磁盘与记忆都不动'));

    var msg = el('div', 'ai-project-msg');
    var say2 = function (t, bad) {
      msg.textContent = t || '';
      msg.title = t || '';
      msg.classList.toggle('bad', !!bad);
    };

    var acts = el('div', 'ai-project-form-acts');
    var saveBtn = el('button', 'ai-project-go', '保存');
    saveBtn.type = 'button';
    var backBtn = el('button', 'ai-project-go ghost', '返回');
    backBtn.type = 'button';
    var dropBtn = el('button', 'ai-project-go danger', '取消登记');
    dropBtn.type = 'button';
    acts.appendChild(saveBtn);
    acts.appendChild(backBtn);
    acts.appendChild(dropBtn);
    box.appendChild(msg);
    box.appendChild(acts);
    menu.appendChild(box);

    backBtn.addEventListener('click', function (ev) {
      ev.stopPropagation();
      form = null;
      if (dropTimer) { clearTimeout(dropTimer); dropTimer = null; }
      render();
    });

    saveBtn.addEventListener('click', function (ev) {
      ev.stopPropagation();
      var req = {
        root: p.root,
        name: nameInp.value,
        aliases: aliasInp.value,
        path: pathInp.value,
        owner: ownerInp.value
      };
      saveBtn.disabled = true;
      say2('保存中…');
      Promise.resolve(api.sceneProjectSave(req)).then(function (r) {
        saveBtn.disabled = false;
        if (!r || !r.ok) { say2('没保存：' + ((r && r.err) || '未知原因'), true); return; }
        var w = (r.warnings && r.warnings.length) ? r.warnings.join('；') : '';
        var renamed = !!r.renamed;
        form = null;
        say(('已保存' + (renamed ? '（原名 ' + p.name + '）' : '') + (w ? ' · ' + w : '')), false);
        try { console.log('[project-edit]', r); } catch (e) { wbWarn(e) }
        fill();
        // 改的是当前项目：工位卡 / Git 面板都指着它，重建一次当前场景让它们跟上
        if (p.current && typeof window.APP_RELOAD_SCENE === 'function') {
          try { window.APP_RELOAD_SCENE(scene); return; } catch (e) { wbWarn(e) }
        }
        if (w) say('已保存，但有提示：' + w, true);
      }).catch(function (err) {
        saveBtn.disabled = false;
        say2('没保存：' + ((err && err.message) || err), true);
      });
    });

    dropBtn.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (!confirmDrop) {
        confirmDrop = 1;
        dropBtn.textContent = '再点一次确认取消登记';
        dropBtn.classList.add('ask');
        say2('只删「' + p.name + '」的登记，磁盘目录与项目记忆都保留；要恢复重接一次即可');
        if (dropTimer) clearTimeout(dropTimer);
        dropTimer = setTimeout(function () {
          confirmDrop = 0;
          dropTimer = null;
          dropBtn.textContent = '取消登记';
          dropBtn.classList.remove('ask');
        }, 6000);
        return;
      }
      confirmDrop = 0;
      if (dropTimer) { clearTimeout(dropTimer); dropTimer = null; }
      dropBtn.disabled = true;
      say2('取消登记中…');
      Promise.resolve(api.sceneProjectUnregister({ root: p.root })).then(function (r) {
        dropBtn.disabled = false;
        if (!r || !r.ok) { say2('没取消：' + ((r && r.err) || '未知原因'), true); return; }
        form = null;
        var w = (r.warnings && r.warnings.length) ? r.warnings.join('；') : '';
        say('已取消登记：' + ((r.removed && r.removed.name) || '') + (r.cleared && r.cleared.length ? '（已清 ' + r.cleared.join(' / ') + ' 的定位）' : '') + (w ? ' · ' + w : ''), !!w);
        fill();
        if (p.current && typeof window.APP_RELOAD_SCENE === 'function') {
          try { window.APP_RELOAD_SCENE(scene); return; } catch (e) { wbWarn(e) }
        }
      }).catch(function (err) {
        dropBtn.disabled = false;
        say2('没取消：' + ((err && err.message) || err), true);
      });
    });
  };


  var fill = function () {
    btn.disabled = true;
    return Promise.resolve(api.sceneProjects(scene, meta.id)).then(function (r) {
      if (!r || !r.ok) { btn.textContent = '项目 ▾'; say('项目列表读取失败：' + ((r && r.err) || '未知'), true); return; }
      projects = r.projects || [];
      var cur = projects.filter(function (p) { return p.current; })[0] || null;
      btn.textContent = (cur ? cur.name : '项目') + ' ▾';
      btn.title = '切换项目' + (cur ? '（当前：' + cur.root + '）' : '') + '\n只换项目定位，会话 / 人格 / 记忆都不动；Git 面板跟着换';
      render();
      btn.disabled = false;
    }).catch(function (err) {
      btn.textContent = '项目 ▾';
      say('项目列表读取失败：' + ((err && err.message) || err), true);
    });
  };

  var run = function (value) {
    btn.disabled = true;
    say(value === '__add__' ? '选择目录…' : '切换中…（未登记的项目会先接入，稍等）');
    var call = value === '__add__' ? api.sceneAddProject(scene, meta.id) : api.sceneSwitchProject(scene, meta.id, value);
    Promise.resolve(call).then(function (r) {
      if (!r || !r.ok) {
        if (r && r.canceled) { say(''); btn.disabled = false; fill(); return; }
        say('切换失败：' + ((r && r.err) || '未知原因'), true);
        try { console.error('[project-switch]', r); } catch (e) { wbWarn(e) }
        btn.disabled = false;
        fill();
        return;
      }
      try { console.log('[project-switch] 已切换', r); } catch (e) { wbWarn(e) }
      projectSwitchNotice = (r.warnings && r.warnings.length) ? r.warnings.join('；') : '';
      var rebuild = window.APP_RELOAD_SCENE;
      if (typeof rebuild === 'function') {
        try { rebuild(scene); return; } catch (e) { wbWarn(e) }
      }
      say('已写盘，但界面没能自动重建：请点标题栏 ⟳', true);
      btn.disabled = false;
    });
  };

  btn.addEventListener('click', function (ev) { ev.stopPropagation(); showMenu(); });
  fill();

  return function () {
    close();
    try { menu.remove(); } catch (e) { wbWarn(e) }
    document.removeEventListener('pointerdown', onDocDown, true);
    document.removeEventListener('keydown', onKey, true);
  };
};

// 会话条（2026-11-13）：一个场景有多条会话（一条主会话 + N 条临时会话），面板一次只显示一条。
//   菜单挂 body（面板 overflow 与 <webview> 都裁不到它）；列表/新建走主进程 IPC；
//   切换由面板自己写分区键 + 重载，只影响本面板，不改场景配置。
var mountSessionRail = function (meta, acts, onPick) {
  var api = window.app || {};
  if (typeof api.sceneSessions !== 'function') return null;   // 主进程还是旧的：不挂，别半残
  var scene = String(meta.scenario || '');
  var panelId = String(meta.id || '');
  var btn = el('button', 'ai-project-btn', '会话 ▾');
  btn.type = 'button';
  btn.disabled = true;
  btn.title = '本场景的会话：主会话 + 临时会话。点一条即切过去（只影响本面板，不改场景配置）';
  acts.insertBefore(btn, acts.firstChild);

  var menu = el('div', 'ai-project-menu');
  menu.setAttribute('role', 'menu');
  menu.style.display = 'none';
  document.body.appendChild(menu);

  var rows = [];
  var curId = String(meta.sessionId || '');
  var curTitle = String(meta.sessionTitle || '');
  var curCwd = '';      // 当前 pin 的工作目录（scene:sessions 回传），用来标「当前项目」
  var open = false;
  var naming = false;   // 正在填「用途」时别让后台的 fill 把输入框冲掉

  var toast = function (msg, bad, ms) {
    try { if (typeof window.__tbsToast === 'function') { window.__tbsToast(msg, !!bad, ms || (bad ? 10000 : 5000)); return; } } catch (e) { wbWarn(e) }
    btn.title = msg;   // 顶栏通知还没就绪（老壳）才退到悬停提示，别静默吞掉
  };
  var place = function () {
    var r = btn.getBoundingClientRect();
    var w = Math.max(240, Math.min(420, Math.round(r.width) + 220));
    menu.style.left = Math.round(Math.max(6, Math.min(r.left, window.innerWidth - w - 8))) + 'px';
    menu.style.top = Math.round(r.bottom + 4) + 'px';
    menu.style.minWidth = w + 'px';
  };
  var close = function () { naming = false; if (!open) return; open = false; menu.style.display = 'none'; };
  var showMenu = function () {
    if (open) { close(); return; }
    place();
    menu.style.display = '';
    open = true;
    fill();   // 每次打开都重读：别拿旧表糊人（新建 / 归档可能发生在别处）
  };
  var onDocDown = function (ev) {
    if (!open) return;
    if (menu.contains(ev.target) || btn.contains(ev.target)) return;
    close();
  };
  var onKey = function (ev) { if (ev.key === 'Escape') close(); };
  document.addEventListener('pointerdown', onDocDown, true);
  document.addEventListener('keydown', onKey, true);

  var curRow = function () {
    return rows.filter(function (s) { return String(s.id) === curId; })[0] || null;
  };
  var label = function () {
    var cur = curRow();
    var t = String((cur && cur.title) || curTitle || '未绑定');
    // 2026-11-30：只标「主」（所有场景共用那条）；按目录建的会话名字就是目录名，不再叫它「临时」
    var tag = (rows.length && (!cur || cur.primary)) ? '主 · ' : '';
    btn.textContent = (rows.length ? tag : '') + t + ' ▾';
    btn.title = '本场景的会话：主 + 临时（共 ' + rows.length + ' 条）。点一条即切过去，只影响本面板';
  };
  // 2026-12-01（用户选 A：会话按目录分组）：菜单按「目录 = 工作区」分组，
  //   当前项目那组排最前，组内主会话置顶、其余按最近活跃排；目录名就是项目名。
  var render = function () {
    if (naming) return;
    menu.innerHTML = '';
    // 2026-12-01 用户要求：已归档的对话不列出来（要恢复去工作台设置页取消归档）
    var shown = rows.filter(function (s) { return !s.archived; });
    var groups = [];
    var byKey = {};
    shown.forEach(function (s) {
      var key = String(s.dir || '') || '（无目录）';
      if (!byKey[key]) { byKey[key] = { dir: key, cwd: String(s.cwd || ''), items: [] }; groups.push(byKey[key]); }
      byKey[key].items.push(s);
    });
    var latest = function (g) { return g.items.reduce(function (a, s) { return Math.max(a, Number(s.at || 0)); }, 0); };
    groups.sort(function (a, b) {
      var ca = curCwd && a.cwd && a.cwd.toLowerCase() === curCwd.toLowerCase() ? 1 : 0;
      var cb = curCwd && b.cwd && b.cwd.toLowerCase() === curCwd.toLowerCase() ? 1 : 0;
      return (cb - ca) || (latest(b) - latest(a));
    });
    groups.forEach(function (g) {
      var isCurDir = curCwd && g.cwd && g.cwd.toLowerCase() === curCwd.toLowerCase();
      var gt = el('div', 'ai-project-group', g.dir + (isCurDir ? ' · 当前项目' : ''));
      gt.title = g.cwd || g.dir;
      menu.appendChild(gt);
      g.items.forEach(function (s) {
        var it = el('button', 'ai-project-item' + (String(s.id) === curId ? ' cur' : ''));
        it.type = 'button';
        var line = el('span', 'ai-project-line');
        line.appendChild(el('span', 'ai-project-name', String(s.title || '(未命名)')));
        line.appendChild(el('span', 'ai-project-tag', s.primary ? '主' : (s.archived ? '归档' : '会话')));
        it.appendChild(line);
        if (s.archived) {
          it.disabled = true;
          it.title = '已归档的会话：不能再作为当前会话（要恢复请到工作台设置页取消归档）';
        } else {
          it.title = (String(s.id) === curId ? '当前显示' : '切到这条会话') + '\n' + s.id;
          it.addEventListener('click', function (ev) { ev.stopPropagation(); close(); pick(s); });
        }
        menu.appendChild(it);
      });
    });
    if (!shown.length) menu.appendChild(el('div', 'ai-project-empty', '这个场景还没有会话'));
    var add = el('button', 'ai-project-item add');
    add.type = 'button';
    var al = el('span', 'ai-project-line');
    al.appendChild(el('span', 'ai-project-name', '＋ 新建临时会话'));
    add.appendChild(al);
    add.appendChild(el('span', 'ai-project-path', '同目录、同一套场景身份；用完归档，不写场景记忆（那是主会话的事）'));
    add.addEventListener('click', function (ev) { ev.stopPropagation(); close(); addTemp(); });
    menu.appendChild(add);
  };

  // 切到某条会话时，项目指针跟着它的目录走（文件 / Git / 预览一起切）
  //   未登记的目录不切指针（别把场景改坏），只切会话本身。
  var syncProject = function (cwd) {
    if (!cwd || !curCwd || cwd.toLowerCase() === curCwd.toLowerCase()) return Promise.resolve(null);
    if (typeof api.sceneProjects !== 'function' || typeof api.sceneSwitchProject !== 'function') return Promise.resolve(null);
    return Promise.resolve(api.sceneProjects(scene, panelId)).then(function (r) {
      var hit = r && r.ok && (r.projects || []).filter(function (p) {
        return String(p.root || '').toLowerCase() === cwd.toLowerCase();
      })[0];
      if (!hit) return null;
      return api.sceneSwitchProject(scene, panelId, hit.root);
    }).catch(function () { return null; });
  };

  var pick = function (s) {
    if (String(s.id) === curId) { toast('已经在显示这条会话了', false, 3000); return; }
    btn.disabled = true;
    Promise.resolve(syncProject(String(s.cwd || ''))).then(function () {
      return onPick(s);
    }).then(function (r) {
      if (!r || !r.ok) {
        toast('切到「' + String(s.title || s.id) + '」失败：' + ((r && r.err) || '未知原因'), true);
        btn.disabled = false;
        return;
      }
      curId = String(s.id);
      curTitle = String(s.title || '');
      if (s.cwd) curCwd = String(s.cwd);
      label(); render();
      btn.disabled = false;
      toast('已切到「' + String(s.title || s.id) + '」', false, 4000);
    }).catch(function (err) {
      toast('切换失败：' + String((err && err.message) || err), true);
      btn.disabled = false;
    });
  };

  // 新建临时会话：先出就地输入框问「用途」（Electron 不支持 window.prompt，别用它）
  // 新建会话（2026-12-01 用户选 A）：不问你选目录 —— 默认就建在「当前项目」的目录里，
  //   和 DSH 原生一样（当前工作区里新建会话）。要换项目，先切项目再新建。
  var addTemp = function () {
    naming = true;
    menu.innerHTML = '';
    var wrap = el('div', 'ai-project-naming');
    var inRow = el('span', 'ai-project-line');
    var inp = el('input', 'ai-project-input');
    inp.type = 'text';
    inp.maxLength = 24;
    inp.placeholder = '用途（可留空，如 排错 / 调研）· 只用于命名';
    inRow.appendChild(inp);
    wrap.appendChild(inRow);
    var tip = el('div', 'ai-project-path', '建在当前项目：' + (curCwd || '本场景目录'));
    wrap.appendChild(tip);
    var go = el('button', 'ai-project-go', '建');
    go.type = 'button';
    var cancel = el('button', 'ai-project-go ghost', '取消');
    cancel.type = 'button';
    var row = el('span', 'ai-project-line');
    row.appendChild(go);
    row.appendChild(cancel);
    wrap.appendChild(row);
    menu.appendChild(wrap);
    try { inp.focus(); } catch (e) { wbWarn(e) }
    inp.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); create(inp.value); }
      else if (ev.key === 'Escape') { ev.preventDefault(); close(); }
    });
    go.addEventListener('click', function (ev) { ev.stopPropagation(); create(inp.value); });
    cancel.addEventListener('click', function (ev) { ev.stopPropagation(); close(); });
  };

  // 真建：标题由主进程定（`<场景>-临时-<用途>-<MMDDHHmm>`），目录 = 当前项目；建完直接切过去
  var create = function (purpose) {
    naming = false;
    btn.disabled = true;
    menu.innerHTML = '';
    menu.appendChild(el('div', 'ai-project-empty', '正在建会话…（第一次可能要几秒）'));
    Promise.resolve(api.sceneNewSession(scene, panelId, String(purpose || ''), {})).then(function (r) {
      if (!r || !r.ok) {
        if (r && r.canceled) { btn.disabled = false; fill(); return; }
        toast('新建会话失败：' + ((r && r.err) || '未知原因') + ((r && r.log) ? '（详情见 外壳\\server.log）' : ''), true, 12000);
        btn.disabled = false;
        fill();
        return;
      }
      var dirOf = function (p) {
        return String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
      };
      rows.unshift({
        id: String(r.id), title: String(r.title || ''), primary: false, archived: false,
        temp: true, at: Date.now(),
        cwd: String(r.cwd || curCwd || ''), dir: String(r.cwd || curCwd || '') ? dirOf(r.cwd || curCwd) : ''
      });
      render();
      return Promise.resolve(onPick({ id: r.id, title: r.title })).then(function (sw) {
        btn.disabled = false;
        if (sw && sw.ok) {
          curId = String(r.id);
          curTitle = String(r.title || '');
          label(); render();
          toast('已新建并切到「' + String(r.title || r.id) + '」', false, 6000);
        } else {
          toast('新会话「' + String(r.title || r.id) + '」建好了，但没能切过去：' + ((sw && sw.err) || '未知原因'), true, 12000);
        }
      });
    }).catch(function (err) {
      toast('新建临时会话失败：' + String((err && err.message) || err), true);
      btn.disabled = false;
      fill();
    });
  };

  var fill = function () {
    return Promise.resolve(api.sceneSessions(scene, panelId)).then(function (r) {
      if (!r || !r.ok) {
        btn.textContent = '会话 ▾';
        btn.title = '会话列表读取失败：' + ((r && r.err) || '未知原因');
        btn.disabled = false;
        return;
      }
      rows = Array.isArray(r.sessions) ? r.sessions : [];
      curCwd = String(r.cwd || '');
      if (!curId) curId = String((r.bound && r.bound.id) || '');
      if (!curTitle) curTitle = String((r.bound && r.bound.title) || '');
      label(); render();
      btn.disabled = false;
    }).catch(function (err) {
      btn.textContent = '会话 ▾';
      btn.title = '会话列表读取失败：' + String((err && err.message) || err);
      btn.disabled = false;
    });
  };

  btn.addEventListener('click', function (ev) { ev.stopPropagation(); showMenu(); });
  fill();

  return {
    fill: fill,
    // 主会话换了人（换会话 / 自动换会话）：丢掉本条的临时指针，重新按 json 那条收口
    reset: function () { curId = ''; curTitle = ''; return fill(); },
    cleanup: function () {
      close();
      try { menu.remove(); } catch (e) { wbWarn(e) }
      document.removeEventListener('pointerdown', onDocDown, true);
      document.removeEventListener('keydown', onKey, true);
    }
  };
};

// ============ 人格场景 · 对话列表（2026-11-30）============
// 一个 agent 一条主会话：列表平铺，不按目录分组；只服务「新建 / 切换 / 归档」。
// 数据复用 scene:sessions（按 cwd + 标题归属筛），换绑走 session:new-main / switch-main / archive-main，
// 主进程改完所有场景 json 后广播 harness:rotated{global:true}；
// 渲染层只重挂当前场景的 AI 对话面板（APP_REFRESH_HARNESS），不整场重画。
function convTimeLabel(at) {
  const ms = Number(at || 0);
  if (!ms) return '';
  const d = new Date(ms);
  if (isNaN(d.getTime())) return '';
  const now = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const hm = p(d.getHours()) + ':' + p(d.getMinutes());
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  if (sameDay) return '今天 ' + hm;
  const y = new Date(now.getTime() - 86400000);
  if (d.getFullYear() === y.getFullYear() && d.getMonth() === y.getMonth() && d.getDate() === y.getDate()) return '昨天 ' + hm;
  if (d.getFullYear() === now.getFullYear()) return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + hm;
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function convPrettyTitle(t) {
  const s = String(t || '').trim() || '(未命名对话)';
  return s.replace(/^胡闹的大肥鱼-对话-/, '胡闹的大肥鱼 · ');
}

// 全局「新对话」入口：人格左侧列表、各场景右侧工具条都调这一个。
// 新建只建一条新主会话并全局换绑，旧对话不归档；广播 harness:rotated{global:true} 后
// 渲染层只重挂当前场景的 AI 对话面板（不停整台工作台）。
function newMainConversation(quiet) {
  const api = window.app || {};
  const toast = function (msg, bad, ms) {
    try {
      if (typeof window.__tbsToast === 'function') { window.__tbsToast(msg, !!bad, ms || (bad ? 12000 : 5000)); return; }
    } catch (e) { wbWarn(e) }
    try { console.warn('[convs] ' + msg); } catch (e2) { /* 可静默：console.warn 自身失败，已无处可写 */ }
  };
  if (window.__newMainConvBusy) {
    toast('正在新建对话，稍等…', false, 3000);
    return Promise.resolve(null);
  }
  if (typeof api.newMainSession !== 'function') {
    toast('主进程/preload 还是旧的：重启工作台后才有「新建对话」', true, 12000);
    return Promise.resolve(null);
  }
  window.__newMainConvBusy = true;
  return Promise.resolve(api.newMainSession()).then(function (r) {
    window.__newMainConvBusy = false;
    if (!r || !r.ok) {
      if (!quiet) toast('新建对话失败：' + ((r && r.err) || '未知原因'), true);
      return r || { ok: false, err: '未知原因' };
    }
    if (!quiet) {
      toast('已新建对话「' + convPrettyTitle(r.title || '') + '」' + ((r.warnings && r.warnings.length) ? ' · ' + r.warnings.join('；') : ''), false, 6000);
    }
    return r;
  }).catch(function (err) {
    window.__newMainConvBusy = false;
    const msg = String((err && err.message) || err);
    if (!quiet) toast('新建对话失败：' + msg, true);
    return { ok: false, err: msg };
  });
}
window.newMainConversation = newMainConversation;

// 全局换会话订阅：必须在没有 AI 面板的场景（如 console）也装好——
// 否则从那里点「新对话」时广播没人接，切到旧缓存场景还会看到旧会话。
// 只在第一次调用时装；harness 面板渲染时也会兜底调一次。
function ensureHarnessRotateSubs() {
  if (window.__harnessRotateSubs) return;
  if (!window.app || typeof window.app.onRotated !== 'function') return;
  window.__harnessRotateSubs = true;
  window.__harnessRotateLabel = window.__harnessRotateLabel || {};
  window.__harnessReload = window.__harnessReload || {};
  try {
    if (typeof window.app.onRotateProgress === 'function') {
      window.app.onRotateProgress((p) => {
        const id = String((p && p.panelId) || '');
        const fn = window.__harnessRotateLabel[id];
        if (typeof fn === 'function') { fn(p && p.stage, p && p.text); return; }
        // 自动触发时没人点按钮：只在 1/3 开场提示一次，别每阶段刷屏
        if (p && String(p.stage) === '1/3' && String(p.text || '').indexOf('自动换会话') === 0) {
          try {
            if (typeof window.__tbsToast === 'function') {
              window.__tbsToast('自动换会话开始：' + String(p.text).replace('自动换会话 · ', '') + '（交接自动写，完成后只刷新 AI 对话面板）', false, 6000);
            }
          } catch (e) { wbWarn(e) }
        }
      });
    }
  } catch (e) { wbWarn(e) }
  try {
    window.app.onRotated((p) => {
      // 2026-11-30：主会话换人 = 所有场景 json 一起换，但界面只重挂
      //   当前场景的 AI 对话面板（harness / conversations）；后台缓存场景
      //   直接作废，切过去时按新 sessionId 冷建。不要 APP_RELOAD_SCENE 整场重画。
      if (p && p.global) {
        try {
          if (typeof window.APP_REFRESH_HARNESS === 'function') {
            const handled = window.APP_REFRESH_HARNESS();
            if (handled) return;
          }
        } catch (e) { wbWarn(e) }
        // 兜底：没有可刷新的本地舞台（例如正停在原生引擎页）再整场重建
        try {
          if (typeof window.APP_RELOAD_SCENE === 'function') {
            const done = window.APP_RELOAD_SCENE();
            if (done && typeof done.catch === 'function') {
              done.catch((e) => {
                try { window.__tbsToast('场景重建失败：' + ((e && e.message) || e) + '（可切走再切回）', true, 8000); } catch (x) { wbWarn(x) }
              });
            }
          }
        } catch (e) { wbWarn(e) }
        return;
      }
      const fn = window.__harnessReload[String((p && p.panelId) || '')];
      if (typeof fn === 'function') fn(p);
      // 换过主会话后，会话条上的「主」要换人 —— 顺手刷新一下（失败不影响重载）
      const rf = window.__railRefresh && window.__railRefresh[String((p && p.panelId) || '')];
      if (typeof rf === 'function') { try { rf(); } catch (e) { wbWarn(e) } }
    });
  } catch (e) { wbWarn(e) }
}
// 脚本加载即装订阅；此时 window.app 已由 preload 暴露
ensureHarnessRotateSubs();
