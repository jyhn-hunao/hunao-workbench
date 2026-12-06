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
    try { console.warn('[convs] ' + msg); } catch (e2) { /* ignore */ }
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

renderers.conversations = (body, meta, head) => {
  body.classList.add('convs-panel');
  const api = window.app || {};
  const scene = String((meta && meta.scenario) || 'pet');
  const panelId = String((meta && meta.targetPanel) || 'pet-ai');
  const toast = function (msg, bad, ms) {
    try {
      if (typeof window.__tbsToast === 'function') { window.__tbsToast(msg, !!bad, ms || (bad ? 12000 : 5000)); return; }
    } catch (e) { wbWarn(e) }
    try { console.warn('[convs] ' + msg); } catch (e2) { /* ignore */ }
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
  return function () { try { clearInterval(timer); } catch (e) { /* ignore */ } };
};

renderers.harness = (body, meta, head) => {
  body.classList.add('harness-panel');

  // 标题栏（标题行）加「重新加载」按钮 + 精简模式状态
  let wv = null;
  let hostTimer = null;   // 加载后注入兜底窗口（12s）
  let pinTimer = null;    // 常驻轻量 tick（6s：只调 __pinTick，不再整份重投）
  let pinFullTimer = null; // 整份脚本兜底重投（60s：防 webview 内部重载后守卫失效）
  let followTimer = null; // 会话带项目走：2s 一拍读「本分区当前会话」（只对写了 sessionProjectFollow 的面板开）
  let cssDone = false;    // 本页样式只插一次（换页 dom-ready 复位）
  let fixDone = false;    // 本页 fix/pin 脚本只装一次（之后只取轻量状态，不再每轮重投 25KB）
  // 2026-12-03：首轮注入失败计数。webview 刚挂上时 guest 还没就绪，HARNESS_FIX_JS 会抛
  //   「GUEST_VIEW_MANAGER_CALL: Script failed to execute」——下一轮本来就会重试，不必按错误刷日志；
  //   连续失败 3 次才说明脚本真坏了，报一次（injectWarned）不刷屏。
  let injectFails = 0;
  let injectWarned = false;
  // 2026-12-02：重载去重必须放在 injectFix 外 —— 原来它是 injectFix 的局部变量，每 2.5 秒重进都归零，
  //   同一个 needReloadAt 会被反复触发（日志里一次启动 4~5 条 `[pin] reload panel`，expected 与 stored 还相等）。
  let lastPinReloadAt = 0;
  let disposed = false;   // 场景切换后停止一切注入
  let switchCleanup = null;   // 项目下拉的菜单挂在 body 上，场景重建时要摘掉
  let rail = null;            // 会话条（主 + 临时）
  let railCleanup = null;

  // 会话条切换（2026-11-13）：只改「本面板显示哪条会话」，不改场景配置。
  // 1. 写覆盖层 + 本面板分区的会话键（引擎按这个键决定打开哪条）→ 2. 重载本 webview，
  //    新注入的钉会话脚本读到覆盖层，按新会话收敛。（分区是面板私有的，写键不会互抢）
  function switchSession(target) {
    return new Promise((resolve) => {
      const id = String((target && target.id) || '');
      const title = String((target && target.title) || '');
      if (!id) { resolve({ ok: false, err: '缺少会话 id' }); return; }
      if (!wv || typeof wv.executeJavaScript !== 'function') { resolve({ ok: false, err: '对话窗口还没加载好' }); return; }
      const js = "(() => { try {"
        + "sessionStorage.setItem('app_pin_override', JSON.stringify(" + JSON.stringify({ id: id, title: title }) + "));"
        + "sessionStorage.removeItem('app_pin_reloads');"
        + "sessionStorage.removeItem('app_pin_reload_at');"
        + "const k = 'dsh.sessions.current';"
        + "const cur = JSON.parse(localStorage.getItem(k) || '{}');"
        + "localStorage.setItem(k, JSON.stringify(Object.assign({}, cur, { sessionId: " + JSON.stringify(id) + " })));"
        + "return true; } catch (e) { return false; } })()";
      wv.executeJavaScript(js).then(function (ok) {
        if (!ok) { resolve({ ok: false, err: '写会话存储失败（本面板分区不可写）' }); return; }
        try { wv.reload(); } catch (e) { wbWarn(e) }
        resolve({ ok: true });
      }, function (err) { resolve({ ok: false, err: String((err && err.message) || err) }); });
    });
  }

  // 2026-12-01（用户：标题行不该常驻工程诊断）：
  //   正常状态一个字都不显示；只有真异常（未绑定 / 未切到 / 引擎还要选工作区）才出警示小字。
  //   原来常驻的「🔄 重新加载」、可点的「忘掉绑定重新匹配」，以及 精简 / 铺满 / 已钉 / 气泡
  //   这些排障信息，统一收进「⋯」菜单 —— 标题行只留一枚 26px 按钮。
  const diag = el('span', 'harness-diag', '');
  diag.style.display = 'none';
  let diagDetail = '';          // ⋯ 菜单里展开的完整诊断（多行纯文本）
  const resetBind = () => {
    try {
      if (!wv || !wv.executeJavaScript) return;
      // 只清本面板的绑定（键名带面板 id），别把其它 AI 面板的记忆一起清掉
      const js = "try{localStorage.removeItem('app_pin_bind_v2:" + PANEL_KEY + "')}catch(e){}; 'ok'";
      wv.executeJavaScript(js)
        .then(() => { try { wv.reload(); } catch (e) { wbWarn(e) } })
        .catch(() => { /* ignore */ });
    } catch (e) { wbWarn(e) }
  };
  const moreBtn = el('button', 'file-refresh harness-more', '⋯');
  moreBtn.type = 'button';
  moreBtn.title = '更多：重新加载 / 重新匹配会话 / 诊断信息';
  const moreMenu = el('div', 'ai-project-menu harness-more-menu');
  moreMenu.setAttribute('role', 'menu');
  moreMenu.style.display = 'none';
  document.body.appendChild(moreMenu);
  let moreOpen = false;
  const closeMore = () => { moreOpen = false; moreMenu.style.display = 'none'; };
  const placeMore = () => {
    const r = moreBtn.getBoundingClientRect();
    moreMenu.style.left = Math.round(Math.max(6, Math.min(r.left, window.innerWidth - 372))) + 'px';
    moreMenu.style.top = Math.round(r.bottom + 4) + 'px';
    moreMenu.style.minWidth = '320px';
  };
  const moreRow = (text, sub, fn) => {
    const it = el('button', 'ai-project-item');
    it.type = 'button';
    const line = el('span', 'ai-project-line');
    line.appendChild(el('span', 'ai-project-name', text));
    it.appendChild(line);
    if (sub) it.appendChild(el('span', 'ai-project-path', sub));
    it.addEventListener('click', (ev) => { ev.stopPropagation(); fn(); });
    return it;
  };
  const paintMore = () => {
    moreMenu.innerHTML = '';
    moreMenu.appendChild(moreRow('重新加载对话窗口', '引擎页重载；会话与草稿不丢', () => {
      closeMore();
      if (wv) wv.setAttribute('src', wv.getAttribute('src') || '');
      else load();
    }));
    moreMenu.appendChild(moreRow('重新匹配会话', '忘掉记住的标题，按会话名重新找一次', () => { closeMore(); resetBind(); }));
    const d = el('div', 'harness-more-diag');
    d.textContent = diagDetail || '（暂无诊断信息）';
    moreMenu.appendChild(d);
  };
  moreBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (moreOpen) { closeMore(); return; }
    placeMore();
    moreMenu.style.display = '';
    moreOpen = true;
    paintMore();
  });
  const onMoreDown = (ev) => {
    if (!moreOpen) return;
    if (moreMenu.contains(ev.target) || moreBtn.contains(ev.target)) return;
    closeMore();
  };
  document.addEventListener('pointerdown', onMoreDown, true);
  const onMoreKey = (ev) => { if (ev.key === 'Escape') closeMore(); };
  document.addEventListener('keydown', onMoreKey, true);
  if (head) {
    head.classList.add('file-head');
    const acts = el('div', 'file-head-acts ai-head-acts');
    // 顺序：异常小字在左、⋯ 在最右。正常时小字不占位，标题行只剩一枚按钮。
    acts.appendChild(diag);
    acts.appendChild(moreBtn);
    // 2026-11-30：面板级「换会话」按钮已撤。8 个场景共用一条主会话后，换一条必须整台
    //   工作台一起换；入口收在人格场景左侧「对话」列表与各场景右侧「新对话」。
    //   换绑后由 APP_REFRESH_HARNESS 只重挂当前场景的 AI 对话面板（新分区 + 新 SESSION_ID）。
    if (meta && meta.id) {
      ensureHarnessRotateSubs();
      // 本面板的重载器：非全局换会话按 panelId 调它，只重建这一块（当前全局路径已走 APP_REFRESH_HARNESS）
      window.__harnessReload = window.__harnessReload || {};
      window.__harnessReload[meta.id] = () => {
        try {
          if (!wv) return;
          // 2026-11-17（P0：换会话后面板停在「选择工作区」空白页）：换会话改了场景 json 的绑定，
          //   但 webview 的分区名带绑定 sessionId 后 8 位（见 panelPartition），注入脚本的 SESSION_ID 也是创建时的旧值
          //   ⇒ 旧分区里 dsh.sessions.current 仍是**已归档的旧会话**，只 reload 引擎就打不开它，退到无会话欢迎页。
          //   ⇒ 必须按新 meta 重建（新分区 + 新 SESSION_ID）；只重建"本窗口网格里确实挂着的这一个面板"，
          //     在别的窗口/场景的，由那个窗口自己重建（这里 if 不成立就退回单面板 reload）。
          const sid = String(meta.id || '').replace(/["\\]/g, '\\$&');
          const here = document.querySelector('.panel[data-panel-id="' + sid + '"]');
          if (here && typeof window.APP_RELOAD_SCENE === 'function') {
            const sceneId = String((here.__meta && here.__meta.scenario) || meta.scenario || '');
            const done = window.APP_RELOAD_SCENE(sceneId || undefined);
            if (done && typeof done.catch === 'function') {
              done.catch((e) => {
                try { window.__tbsToast('面板重建失败：' + ((e && e.message) || e) + '（可切走再切回本场景）', true, 8000); } catch (x) { wbWarn(x) }
              });
            }
            return;
          }
          // 兜底：面板不在这张网格里（别的窗口会自己重建）⇒ 老做法，先摘掉会话条的临时覆盖再 reload
          const back = () => { try { if (wv && wv.reload) wv.reload(); } catch (e) { wbWarn(e) } };
          if (typeof wv.executeJavaScript === 'function') {
            wv.executeJavaScript("try{sessionStorage.removeItem('app_pin_override')}catch(e){}; 'ok'")
              .then(back, back);
          } else back();
        } catch (e) { wbWarn(e) }
      };
    }
    // 桌宠参数不挂标题栏：统一走「设置 → 人格」卡（2026-11-25）。
    head.appendChild(acts);
    // 程序开发场景：标题栏再加一个「项目」按钮（换项目 = 换会话 + 换 Git 仓库 + 文件面板跟过去）
    if (meta.projectSwitch) switchCleanup = mountProjectSwitch(meta, acts);
    // 会话条（2026-11-13）：一个场景多条会话（主 + 临时），这里能看到 / 能新建 / 能切。
    // 2026-11-30：一个 agent 一条主会话 ⇒ 全局只有 pet-convs 一个切换入口；
    //   其余 AI 面板的 json 已写 `sessionRail: false`，面板级会话条不再挂（否则只在单面板里切，等于绕开全局换绑）。
    if (meta.sessionRail !== false && meta.sessionId && window.app && typeof window.app.sceneSessions === 'function') {
      rail = mountSessionRail(meta, acts, switchSession);
      if (rail) {
        railCleanup = rail.cleanup;
        window.__railRefresh = window.__railRefresh || {};
        window.__railRefresh[String(meta.id)] = rail.reset;
      }
    }
  }

  const msg = el('div', 'harness-loading', '正在加载对话窗口…');
  body.appendChild(msg);

  // 内嵌窗口只显示聊天框：隐藏左侧菜单栏、右侧详情列、对话区顶部标题栏、对话轨迹 turn rail、宽度拖条。
  // 主策略 = CSS 优先（不依赖 JS）：应用框架带内联 grid-template-columns 且含 minmax(0,1fr) 中列，
  // 用 !important 强制成 0 / 1fr / 0；标题栏 data-phase>header、拖条 data-width-handle、手柄 data-side 稳定属性。
  // 兜底 = JS 常驻（MutationObserver + 定时器）纠正 React 重渲染。
  // 2026-11-26 修「AI 面板会话没铺满」（用户截图：消息挤在右侧约 380px 窄条、左边整片空）：
  //   真因在引擎 0.2.2 的 AppFrame —— 它把三列写成**显式定位**（`AppFrame.tsx:296` 内联
  //   `${sidebar}px minmax(0,1fr) minmax(0px,Npx)`，而 `.sidebarCol` 是 grid-column:1、
  //   `.centerCol` 是 grid-column:2、`.rightbarCol` 是 grid-column:3，写在 AppFrame.module.css）。
  //   旧规则只把列定义压成单列 `minmax(0, 1fr)`，**没动子元素的 grid-column**：
  //   定义里只剩 1 列，`.centerCol` 的 `grid-column: 2` 会**创建一条隐式 auto 列** ——
  //   auto 列宽度由内容决定，于是会话列塌成内容宽（实测 366/384px）；第 1 列的 1fr 没人用，
  //   就空在左边。这就是「左边全空、内容贴右边一条」的形态。
  //   ★列定义与子元素定位必须成对改★：压单列的同时把所有直接子元素归到第 1 列（`> * { grid-column: 1 / -1 }`）。
  //   0.2.2 的 AppFrame 根只有一个 CSS Module 类（`css.frame`），所以用 `[class*="frame"]` 收窄，
  //   不再用裸 `[style*=...]` —— 那会误伤页面里别的内联 grid（composer 等处），把它们也压成单列造成重叠。
  //   CSS 这半边只作 JS 没跑起来时的兜底；精确纠正在下面 HARNESS_FIX_JS 的 fix() 里（按 chat-flow 定位 center）。
  // 2026-12-01（用户反馈：点左上「会话列表」开关只灰一层、列表不出来）：
  //   引擎侧栏是 grid 第 1 列；面板窄时点开关走的是「抽屉」（遮罩 + 覆盖层）。
  //   此前无条件 `display:none` 侧栏 + 把 grid 压成单列 ⇒ 遮罩出来了、列表被我们压掉，看着就是 bug。
  //   **只给程序开发开**（用户口径：只有这一处需要原生的目录 / 会话切换，别的场景用不到）：
  //   面板 json 写 `nativeSidebar: true` 才放开引擎左列；其余面板保持「只显示聊天框」，
  //   并且把那个会出灰罩的开关一起收掉（见下面 [data-shell-leading] / [data-sidebar-mask]）。
  const NATIVE_SIDE = !!(meta && meta.nativeSidebar);
  const HARNESS_CHAT_CSS = NATIVE_SIDE ? [
    // 只收右侧详情列与宽度拖条；左侧留给引擎自己（会话列表 / 项目切换都在里面）
    '[class*="frame"][style*="grid-template-columns"] [class*="rightbarCol"], [class*="frame"][style*="grid-template-columns"] [data-side="details"] { display: none !important; }',
    '[class*="frame"][style*="grid-template-columns"] [data-width-handle] { display: none !important; }',
    HARNESS_WIDE_CSS
  ].join('\n') : [
    '[class*="frame"][style*="grid-template-columns"] { grid-template-columns: minmax(0, 1fr) !important; }',
    '[class*="frame"][style*="grid-template-columns"] > * { grid-column: 1 / -1 !important; }',
    // 侧栏 / 详情列：0.2.2 用 CSS Module 的 sidebarCol / rightbarCol（`data-side` 只在宽度拖条上），
    // 两套选择器都留 —— 老版靠 data-side，新版靠类名。
    '[class*="frame"][style*="grid-template-columns"] [class*="sidebarCol"], [class*="frame"][style*="grid-template-columns"] [class*="rightbarCol"] { display: none !important; }',
    '[class*="frame"][style*="grid-template-columns"] [data-side="sidebar"], [class*="frame"][style*="grid-template-columns"] [data-side="details"] { display: none !important; }',
    // 2026-12-01：侧栏收掉之后，面板上还留着「抽屉开关」和一个抽屉遮罩（点开只有一层灰、列表不出来）
    //   —— 开关与遮罩一起藏掉，这里根本不给「展开」的入口。
    '[class*="frame"][style*="grid-template-columns"] [data-shell-leading], [class*="frame"][style*="grid-template-columns"] [data-sidebar-mask] { display: none !important; }',
    '[class*="frame"][style*="grid-template-columns"] [data-phase] > header { display: none !important; }',
    '[class*="frame"][style*="grid-template-columns"] [data-width-handle] { display: none !important; }',
    // 文字铺满：老写法 `[data-phase] { --dsh-chat-content-width: 100% !important }` 在引擎 0.1.6 上
    // **整条空转**（[data-phase] 不是会话相位容器、变量也不是在别处算的）——详见文件上方
    // 「会话列铺满」那段实测说明。现在改成盖 max-width + 沿祖先链压变量，与场景 0 共用同一组常量。
    HARNESS_WIDE_CSS
  ].join('\n');

  // 聊天气泡 + 不显示思考过程（2026-11-18 用户要求）：面板级开关，只有写了 chatStyle/bubble 或 hideThinking 的面板才注入。
  // 依据引擎 ui-chat 的 DOM 契约（0.2.1-rc.3 里 dsh-client-ui-chat/lib/client.js 实测）：
  //   · 用户消息本身就是气泡（MessageItem 的 bubble 类，引擎自带，这里不动）
  //   · 过程折叠条 = [data-turn-process]（"思考 · N 步 · 12s"那一行）
  //   · 过程节点 = [data-chat-flow-kind="turn-process"]（展开后的步骤 / 工具卡都在它里面）
  //   · 答案 = [data-chat-flow-kind="assistant-step"]，顶层的才带 data-chat-flow-key
  // ⚠ 这些 data 属性是引擎内部契约，升级换版就可能变 —— 所以 diag 里回显命中数（见 BUBBLE_DIAG_JS），
  //   别当它永久有效；命中 0 说明选择器漂了，回来改这一组即可。
  const WANT_BUBBLE = !!(meta && (meta.chatStyle === 'bubble' || meta.hideThinking === true));
  const HARNESS_BUBBLE_CSS = [
    // 0. 整条对话流收紧一点（引擎默认 16px，聊天观感偏松；只影响本面板）
    '[data-chat-flow] { --dsh-chat-flow-gap: 12px; }',
    // 1. 过程区整块不显示（思考、工具调用、子代理步骤都在里面）
    '[data-chat-flow] [data-chat-flow-kind="turn-process"]:not([data-turn-process-answer]) { display: none !important; }',
    '[data-chat-flow] [data-turn-process] { display: none !important; }',
    '[data-chat-flow] [data-step-process] { display: none !important; }',
    // 2. 助手回答：左侧气泡
    //    层次用 bg-layer-2（比页面底高一档，浅/深主题都可见），border-l2 细边撑住轮廓；
    //    左下角留小圆角当"说话方向"，与用户气泡的右下小圆角对称。
    '[data-chat-flow] [data-chat-flow-kind="assistant-step"] {' +
      ' box-sizing: border-box;' +
      ' max-width: 88%;' +
      ' margin: 0 0 8px;' +
      ' padding: 12px 16px;' +
      ' background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.10));' +
      ' border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.26));' +
      ' border-radius: var(--dsw-radius-lg, 14px) var(--dsw-radius-lg, 14px) var(--dsw-radius-lg, 14px) 6px;' +
      ' }',
    // 2.1 同一条回复被拆成多步时贴紧，别变成一摞卡片
    '[data-chat-flow] [data-chat-flow-kind="assistant-step"] + [data-chat-flow-kind="assistant-step"] { margin-top: -2px; }',
    // 3. 用户气泡：引擎自带背景与对齐，只统一圆角，右下收小与助手气泡对称
    '[data-chat-flow] [class*="bubble"] { border-radius: var(--dsw-radius-lg, 14px) var(--dsw-radius-lg, 14px) 6px var(--dsw-radius-lg, 14px) !important; }',
    // 4. 输入条同款圆角；聚焦时才出描边（平时不抢视线）
    '[data-composer-card] { border-radius: var(--dsw-radius-lg, 14px); }',
    '[data-composer-card]:focus-within { border-color: var(--dsw-alias-border-l3, rgba(127,127,127,.45)); }',
    // 5. 过程里的工具卡万一没被上面覆盖到（引擎把节点提到顶层时），也收掉
    '[data-chat-flow] [data-chat-flow-key][data-chat-flow-kind="tool-call"],' +
      '[data-chat-flow] [data-chat-flow-key][data-chat-flow-kind="tool-result"] { display: none !important; }'
  ].join('\n');
  const BUBBLE_DIAG_JS = `(() => {
    const flow = document.querySelector('[data-chat-flow]');
    if (!flow) return '';
    const nodes = flow.querySelectorAll('[data-chat-flow-kind="turn-process"], [data-turn-process]');
    const ans = flow.querySelectorAll('[data-chat-flow-kind="assistant-step"]');
    const ok = nodes.length === 0 || Array.prototype.every.call(nodes, (e) => getComputedStyle(e).display === 'none');
    return '气泡 ' + ans.length + ' · 过程 ' + nodes.length + (nodes.length ? (ok ? ' 已隐藏 ✓' : ' 未隐藏 ✗') : '');
  })()`;
  // 钉住脚本（幂等：已装则不再重复装定时器；webview 内部重载后 window 重置，可重新注入）
  // pinTarget 支持「会话名」或「会话名数组」：多候选按顺序匹配——① 标题完全相等 ② 包含匹配，
  // **匹配时忽略大小写与空格**（兼容「oa系统运维」↔「<客户>oa系统运维」↔「<客户> OA 系统运维」）。
  // sessionTitle（可选）= 该会话的**完整真实标题**（从引擎会话索引里查到的原文），优先级最高、要求完全相等。
  // 每次注入都会刷新 window.__pinDiag（诊断），宿主面板会把结果写到标题行小字，便于排查。
  // 没写 pinTarget = 「不钉」（下面 clickItem 会直接什么都不做，交给用户自己选会话）。
  // 别再给缺省值塞历史默认「oa系统运维」：那会让主标签的「工作台」对话面板跑去找 OA 会话、
  // 甚至点到别的会话上去（2026-09-19 去掉这个默认值）。
  const rawPin = (meta && meta.pinTarget) || '';
  const pinTargets = (Array.isArray(rawPin) ? rawPin : [rawPin])
    .map(t => String(t == null ? '' : t).trim()).filter(Boolean);
  const PIN_TARGETS_JS = JSON.stringify(pinTargets);
  const PIN_SESSION_JS = JSON.stringify(String((meta && meta.sessionTitle) || '').trim());
  // ★会话 id = 身份校验（不再是"直达通道"）★ 2026-09-19 二次修正：
  //   场景 json 的 sessionId 是引擎真实 id（如 session-XXXXXXXX-…），面板拿它来**核对**
  //   「画面上这条会话是不是我要的那条」——因为会话行 DOM 里没有 id，只有标题，而本机真的
  //   存在过只差一个空格的孪生会话（`DSH 改造` / `DSH改造`），光凭标题会认错人。
  //   ⚠ 早先"写 dsh.sessions.current + reload 直达"的做法一度**删除**过（共用分区下两个面板互抢）；
  //     2026-09-19 三次定稿后**已按新前提重新启用**（一板一分区 ⇒ 各写各的键，见下方 ⓪）。
  //   ⚠ 早先"这些面板里侧栏压根不在 DOM 里、点行不可靠"的说法（2026-09-14）也已作废：
  //     2026-09-19 探针实测：侧栏会话行**加载后 1 秒内就在 DOM 里**（[role="treeitem"] 有 7~8 行），点行有效。
  const PIN_SESSION_ID_JS = JSON.stringify(String((meta && meta.sessionId) || '').trim());
  // 面板身份：分区现在是**一板一分区**（见 panelPartition 与 webview 处的说明），但"记住的会话标题"
  // 仍然按面板分键存 —— 面板重建、场景里换了会话 id 时它还要用，换分区不影响这个键的用途。
  const PANEL_KEY = String((meta && meta.id) || (meta && meta.scenario) || 'ai').replace(/[^A-Za-z0-9_-]/g, '') || 'ai';
  const PIN_PANEL_JS = JSON.stringify(PANEL_KEY);
  // 2026-12-02：程序开发面板（nativeSidebar）的会话由左侧列表决定（铁律 9），钉会话只负责
  //   「首次/没有存储时落到 json 绑的那条」，一旦分区里已有当前会话就放手，绝不按 json 往回拉。
  const PIN_NATIVE_JS = JSON.stringify(NATIVE_SIDE);
  // ★拖文件进对话窗口（2026-09-23 用户要求）：webview 内部页面收 drop，把文件路径插进输入框
  //   （只插入、不自动发送，用户手动回车）。幂等：window.__kunDropGen 装过一次就不再装；
  //   webview 内部真重载时 window 重置 ⇒ 按新页面重新装一遍。
  //   路径链：guest 页面的 webUtils（引擎一般没暴露）→ File.path（老 Electron）→ text/uri-list / text/plain 兜底
  //   （系统文件拖拽 / 素材管理窗口 startDrag 拖回，dataTransfer 里都带 uri-list，能稳定拿到完整路径）。
  //   输入框 = 引擎 Composer 的 contenteditable（data-composer-input，Lexical 宿主），用 execCommand 插入
  //   会触发标准 InputEvent，Lexical 正常感知（只插文本、不拼文件名以外的任何东西）。
  const HARNESS_DROP_JS = `(() => {
    const GEN = 'kun-drop-v1';
    if (window.__kunDropGen === GEN) return;
    window.__kunDropGen = GEN;
    document.addEventListener('dragover', (ev) => {
      if (!ev.dataTransfer) return;
      try { ev.preventDefault(); } catch (e) { wbWarn(e) }
    });
    document.addEventListener('drop', (ev) => {
      if (!ev.dataTransfer) return;
      try { ev.preventDefault(); } catch (e) { wbWarn(e) }
      try { ev.stopPropagation(); } catch (e) { wbWarn(e) }
      const paths = [];
      const files = ev.dataTransfer.files || [];
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        let p = '';
        try { if (window.webUtils && window.webUtils.getPathForFile) p = window.webUtils.getPathForFile(f); } catch (e) { wbWarn(e) }
        if (!p) p = (f && f.path) || '';
        if (p) paths.push(p);
      }
      if (!paths.length) {
        let raw = '';
        try { raw = ev.dataTransfer.getData('text/uri-list') || ev.dataTransfer.getData('text/plain') || ''; } catch (e) { wbWarn(e) }
        String(raw).split(/\\r?\\n/).forEach((line) => {
          const s = line.trim();
          if (!s) return;
          let p = s;
          if (/^file:\\/\\//i.test(s)) {
            try { p = decodeURIComponent(s.replace(/^file:\\/\\//i, '').replace(/^\\/([A-Za-z]:)/, '$1').replace(/\\//g, '\\\\')); } catch (e) { wbWarn(e) }
          }
          if (p) paths.push(p);
        });
      }
      if (!paths.length) return;
      const el = document.querySelector('[data-composer-input]');
      if (!el) return;
      el.focus();
      try { document.execCommand('insertText', false, paths.join('\\n')); } catch (e) { wbWarn(e) }
    });
  })()`;
  const HARNESS_PIN_JS = `(() => {
    // 会话条切换（2026-11-13）：运行时覆盖层优先 —— 面板写 sessionStorage 后重载本 webview，
    // 新注入的这份脚本就按新会话钉；场景配置（json）不动，切场景回来仍回主会话。
    const OVR = (() => { try { return JSON.parse(sessionStorage.getItem('app_pin_override') || 'null'); } catch (e) { return null; } })();
    const TARGETS = (OVR && OVR.id) ? [String(OVR.title || '')].filter(Boolean) : ${PIN_TARGETS_JS};
    const SESSION_TITLE = (OVR && OVR.id) ? String(OVR.title || '') : ${PIN_SESSION_JS};
    const RAW_ID = (OVR && OVR.id) ? String(OVR.id) : ${PIN_SESSION_ID_JS};
    // 2026-12-02：安装包首启的场景 json 会写占位符「__待填__」（等 create-session 回填），它不是引擎 id。
    //   当成"没有 id"走标题兜底，绝不能把它写进 dsh.sessions.current（写进去面板就停在空白/新建页）。
    const SESSION_ID = /^session-[0-9a-z-]+$/i.test(RAW_ID) ? RAW_ID : '';
    const PANEL = ${PIN_PANEL_JS};
    const NATIVE_SIDE = ${PIN_NATIVE_JS};
    // ⚠ 侧栏真实 DOM 结构（依据引擎源码 packages/client/ui-workspace/src/client/rows/Rows.tsx）：
    //   · 会话行  = div[role="treeitem"][aria-selected]，**带 data-row-key="session:<完整 id>"**
    //     （Rows.tsx:657；2026-12-02 复核当前构建）。标题在 <span class*="title"> 里，行内还有
    //     状态点/相对时间/菜单按钮（整行 textContent 带着"3天前"尾巴，不能整行做相等判断）。
    //   · 分组头  = div[role="treeitem"][aria-expanded]（项目/工作区分组，点了只展开分组、不换会话）。
    //   因此：① 有 sessionId 时**只用 data-row-key 精确认人**，不再按标题模糊匹配 ——
    //     人格场景所有会话都以「胡闹的大肥鱼」开头（对话 / 私聊 / 群聊 / 记忆…），前缀匹配必然认错；
    //   ② 只有没有 id 的老配置才退回标题匹配；③ 分组头只用来展开分组，永不点。
    // ⚠ 键里带上本面板"当前的钉会话配置"：改了场景（换会话 / 删掉绑定）就一定换键 ⇒
    //   旧记忆立刻失效。否则会出现"场景 json 里已经删了 id，面板还按记住的标题去点旧会话"的鬼绑定。
    const PIN_SIG = (SESSION_ID || SESSION_TITLE || (TARGETS || []).join('|') || 'none');
    const BIND_KEY = 'app_pin_bind_v2:' + PANEL + ':' + PIN_SIG;
    // ★幂等守卫（2026-09-19 三次定稿补）★：宿主每 5 秒会"轻量重注入"一次本脚本（好让 webview 内部
    //   重载后钉住仍生效），而下面装的是 setInterval ⇒ 每次注入都新装一轮，几分钟就能攒出几十个 4 秒循环，
    //   表现为面板状态小字周期性乱跳、空转扫 DOM（用户实感「每隔一会跳一下」）。
    //   同一份配置（GEN 里含面板名 + 钉会话签名）只装一次；重复注入只做一次轻量 tick（点一次 + 刷诊断）。
    //   webview 内部真重载时 window 重置 ⇒ GEN 自然失效 ⇒ 重新按新页面装一遍，语义不变。
    const GEN = 'pin_v3:' + BIND_KEY;
    if (window.__pinGen === GEN) { try { window.__pinTick && window.__pinTick(); } catch (e) { wbWarn(e) } return; }
    // 绑定 = 本面板上次钉成功的那条会话行的**精确标题**（DOM 里拿不到会话 id，标题就是最可靠的钥匙）；
    // 键名带面板 id，所以多个 AI 面板共用同一个浏览器分区也不会互相串。
    const readBind = () => { try { const s = localStorage.getItem(BIND_KEY); return s ? JSON.parse(s) : null; } catch (e) { return null; } };
    const saveBind = (title) => {
      try { if (title) localStorage.setItem(BIND_KEY, JSON.stringify({ title: String(title) })); } catch (e) { wbWarn(e) }
    };
    // ── localStorage['dsh.sessions.current'] 的读写（引擎用它记住"上次会话"）──
    // ★2026-09-19 三次定稿：写键 + reload 的"直达通道"**已按新前提重新启用**（见下方 ⓪）。
    //   前提变了：每个带 sessionId 的面板现在有**自己的分区**，本面板写的键只有本面板读得到，
    //   所以不会再出现"共用分区时代"的 8 秒级互抢 ⇒ 这条通道是本面板的首选钉法。
    //   （readSel 也重新可以当"本面板状态"用：它现在就是本面板自己分区里的值。）
    const SEL_KEY = 'dsh.sessions.current';
    const readSel = () => { try { return JSON.parse(localStorage.getItem(SEL_KEY) || 'null'); } catch (e) { return null; } };
    const writeSel = (id) => {
      try {
        const cur = readSel() || {};
        localStorage.setItem(SEL_KEY, JSON.stringify(Object.assign({}, cur, { sessionId: String(id) })));
        return true;
      } catch (e) { return false; }
    };
    // ── 会话行身份（2026-12-02 修「重启后主会话换人」）──
    //   引擎会话行自带 data-row-key="session:<完整 id>"；有 id 就按 id 认人，标题只用于显示。
    //   旧的「按标题 / 候选名前缀认人」在人称场景里必然错：所有会话都叫「胡闹的大肥鱼 · …」。
    const rowIdOf = (el) => {
      try {
        let n = el;
        for (let i = 0; n && i < 5; i++, n = n.parentElement) {
          const k = n.getAttribute && n.getAttribute('data-row-key');
          if (k && String(k).indexOf('session:') === 0) return String(k).slice(8);
        }
      } catch (e) { wbWarn(e) }
      return '';
    };
    const selectedRowId = () => {
      try {
        const r = document.querySelector('[role="treeitem"][data-row-key^="session:"][aria-selected="true"]');
        return rowIdOf(r);
      } catch (e) { return ''; }
    };
    const rowById = (id) => {
      try {
        const list = document.querySelectorAll('[role="treeitem"][data-row-key^="session:"]');
        for (let i = 0; i < list.length; i++) if (rowIdOf(list[i]) === String(id)) return list[i];
      } catch (e) { wbWarn(e) }
      return null;
    };
    // 重载次数记在 sessionStorage（**跨 reload 存活**，localStorage 会被应用改写、不适合计数）
    const RELOAD_KEY = 'app_pin_reloads';
    const readReloads = () => { try { return Number(sessionStorage.getItem(RELOAD_KEY) || 0) || 0; } catch (e) { return 0; } };
    const bumpReloads = () => { try { sessionStorage.setItem(RELOAD_KEY, String(readReloads() + 1)); } catch (e) { wbWarn(e) } };
    const clearReloads = () => { try { sessionStorage.removeItem(RELOAD_KEY); } catch (e) { wbWarn(e) } };
    // ★ 节流时间戳也必须跨 reload 存活（2026-09-19 修）：原先记在 window.__pinReloadAt 上，
    //   reload 之后归零 ⇒ "两次之间至少隔 8 秒"实际失效 ⇒ 一个场景挂两个 AI 面板时，两边会
    //   连续互抢同一个当前会话键，抢输的一方重载次数很快用光，最终停在"选择工作区开始"的
    //   新建会话页（症状：切过来偶尔就是新画面）。
    const RELOAD_AT_KEY = 'app_pin_reload_at';
    const readReloadAt = () => { try { return Number(sessionStorage.getItem(RELOAD_AT_KEY) || 0) || 0; } catch (e) { return 0; } };
    const markReloadAt = () => { try { sessionStorage.setItem(RELOAD_AT_KEY, String(Date.now())); } catch (e) { wbWarn(e) } };
    // ── 跨面板「改键 + 重载」令牌：**一板一分区之后已无必要**，代码保留仅作诊断（refreshDiag 会显示它）。
    //    历史：共用分区（主窗口 persist:harness）里 dsh.sessions.current 只有一个值，同一时刻只允许
    //    一个面板改它，才需要这个令牌；现在各面板写各面板分区里的键 ⇒ 令牌恒为空、claimFree() 恒真。
    const CLAIM_KEY = 'app_pin_claim_v1';
    const CLAIM_TTL = 20000;
    const readClaim = () => { try { return JSON.parse(localStorage.getItem(CLAIM_KEY) || 'null'); } catch (e) { return null; } };
    const claimFree = () => {
      const c = readClaim();
      if (!c || !c.panel) return true;
      if (String(c.panel) === String(PANEL)) return true;
      return (Date.now() - Number(c.at || 0)) > CLAIM_TTL;
    };
    const takeClaim = () => { try { localStorage.setItem(CLAIM_KEY, JSON.stringify({ panel: String(PANEL), at: Date.now() })); } catch (e) { wbWarn(e) } };
    const dropClaim = () => {
      try { const c = readClaim(); if (c && String(c.panel) === String(PANEL)) localStorage.removeItem(CLAIM_KEY); } catch (e) { wbWarn(e) }
    };
    // 重载预算（只在本面板**自己分区**的 sessionStorage 里计数，不会被对侧清零）：
    // 前 3 次间隔 ≥8 秒（正常情况下第一次就到位），第 4~5 次转慢车道 ≥25 秒（目标 id 失效时别狂刷），
    // 用完就只走 ① 点侧栏会话行，不会再无休止重载。
    const RELOAD_MAX = 5;
    const reloadGap = () => (readReloads() >= 3 ? 25000 : 8000);
    // ⚠ 归一化**必须保留空格**（只把连续空白压成一个空格）：2026-09-19 实测本机存在"长得一样"的孪生会话
    //   （「DSH 改造」与「DSH改造」、「GUI 页面改造」与「GUI页面改造」），早先这里把空白**全部删掉**（只留字母），
    //   全删了 ⇒ 孪生会话的标题**完全相等** ⇒ 面板把"另一个几乎空白的同名会话"当成目标、还报"✓ 已钉绑定"
    //   ⇒ 用户看到的就是"切过来是空的新画面"（而存储里指向的确实是另一个会话 id）。
    const norm = (x) => String(x == null ? '' : x).toLowerCase().replace(/\\s+/g, ' ').trim();
    // ⚠ 教训（2026-09-14 当天踩过一次，别再犯）：**不要把搜索范围限制在某个"看起来像侧栏"的容器里**。
    //   实测 [data-side="sidebar"] 挂在拖拽手柄上、不是会话列表容器 → 限定范围后候选恒为空 →
    //   一个会话都点不到，面板就停在"新会话/欢迎页"（表现为"每个场景都切不进去"）。
    //   正确做法：全文档找，但 ① 排除聊天内容区（避免点到聊天记录里的同名字样）
    //            ② 绝不点分组头（[aria-expanded]，点了只展开分组）③ 会话行优先。
    const inChat = (e) => {
      try { return !!(e.closest && e.closest('[data-chat-flow],[data-phase]')); } catch (err) { return false; }
    };
    const clickTarget = (e) => (e.closest && e.closest('button,[role="button"],[role="option"],[role="treeitem"],a,li,[aria-selected]')) || e;
    const isRowLike = (e) => !!(e.closest && e.closest('[aria-selected],[data-session-id]'));
    const isGroupHead = (e) => {
      try { return !!(e.hasAttribute && e.hasAttribute('aria-expanded')); } catch (err) { return false; }
    };
    // 元素文本：会话行优先取行内标题节点（整行文本带"3天前"尾巴），其余用自身文本
    const readText = (e) => {
      try {
        if (e.querySelector) {
          const t = e.querySelector('[class*="title"]');
          if (t && t.textContent && t.textContent.trim()) return t.textContent.trim();
        }
      } catch (err) { wbWarn(err) }
      return String((e && e.textContent) || '').replace(/\\s+/g, ' ').trim();
    };
    // 一行会话的"标题文本"（给诊断/记忆用）：标题节点 ＞ 按钮 aria-label 里的「标题」＞ 整行文本
    const rowTitle = (row) => {
      try {
        if (!row) return '';
        const t = row.querySelector ? row.querySelector('[class*="title"]') : null;
        if (t && t.textContent && t.textContent.trim()) return t.textContent.trim();
        const b = row.querySelector ? row.querySelector('[aria-label]') : null;
        if (b) {
          const m = String(b.getAttribute('aria-label') || '').match(/[「『"“]([^」』"”]{1,80})[」』"”]/);
          if (m && m[1].trim()) return m[1].trim();
        }
        return String(row.textContent || '').replace(/\\s+/g, ' ').trim();
      } catch (e) { return ''; }
    };
    // 页面标题 =「<会话名> — DSH 本地构建」/「<会话名> — DeepSeek Harness」：去掉后缀就是会话名（应用自己写的，最权威）
    // ⚠ 本行在模板字符串里：正则的反斜杠必须写两个（写一个会被模板吃掉，guest 侧拿到的是残缺正则 —— 2026-11-17 修）
    const stripSuffix = (s) => String(s == null ? '' : s).replace(/\\s*[—–\\-]\\s*(?:DSH|DeepSeek Harness).*$/i, '').trim();
    // 纯页签名（聊天区顶栏里第一个文本常常只是页签名"对话"），不能当成会话名
    const isTabLabel = (s) => /^(对话|chat|新视图|new view)$/i.test(String(s || '').trim());
    // 当前**已打开**的会话名。⚠ 顺序很重要（2026-09-14 修）：
    //   ① document.title —— 应用把会话名写在这里，最可靠（日志实证："<客户>oa系统运维 — DSH 本地构建"）
    //   ② 侧栏高亮行标题（侧栏多半没渲染，聊胜于无）
    //   ③ 聊天区顶栏文字 —— **放最后**：顶栏第一个文本往往是页签名「对话」，优先用它就会误报
    //      "未切到 · 对话"（状态小字显示错误，功能其实是好的）。
    // 都读不到时返回 ''（例如停在"新会话/欢迎页"）。
    const titleOf = () => {
      const dt = stripSuffix(document.title);
      if (dt && dt !== 'DSH 本地构建' && dt !== 'DeepSeek Harness') return dt;
      try {
        const sel = document.querySelector('[aria-selected="true"]');
        const st = rowTitle(sel);
        if (st && st.length <= 60 && !isTabLabel(st)) return st;
      } catch (e) { wbWarn(e) }
      try {
        const h = document.querySelector('[data-phase] > header');
        const ht = h ? String(h.textContent || '').replace(/\\s+/g, ' ').trim() : '';
        if (ht && ht.length <= 60 && !isTabLabel(ht)) return ht;
      } catch (e) { wbWarn(e) }
      return '';
    };
    // 这个会话名是从哪儿读来的（只用于诊断显示，便于判断状态小字是否可信）
    const titleSrc = () => {
      const dt = stripSuffix(document.title);
      if (dt && dt !== 'DSH 本地构建') return '页面标题';
      try {
        const st = rowTitle(document.querySelector('[aria-selected="true"]'));
        if (st && st.length <= 60 && !isTabLabel(st)) return '侧栏高亮行';
      } catch (e) { wbWarn(e) }
      try {
        const h = document.querySelector('[data-phase] > header');
        const ht = h ? String(h.textContent || '').replace(/\\s+/g, ' ').trim() : '';
        if (ht && ht.length <= 60 && !isTabLabel(ht)) return '聊天区顶栏';
      } catch (e) { wbWarn(e) }
      return '读不到';
    };
    // 目标清单（绑定标题 ＞ 指定标题 ＞ 候选名）—— 快路径与全扫描共用一份，避免各算一遍。
    // 2026-12-02：有 sessionId 时**不许**再退回候选名前缀（人格场景所有会话都带同一个前缀）；
    //   绑定标题也只在它等于场景里的完整标题时才作数 —— 旧版按前缀钉错过，可能把
    //   「胡闹的大肥鱼 · 私聊 …」记成绑定，不能让它反过来劫持主会话。
    const wantList = () => {
      const bind = readBind();
      const want = [];
      const bindOk = !!(bind && bind.title
        && (!SESSION_ID || !SESSION_TITLE || norm(bind.title) === norm(SESSION_TITLE)));
      if (bindOk) want.push({ n: norm(bind.title), by: '绑定标题:' + bind.title, exactOnly: true });
      if (SESSION_TITLE) want.push({ n: norm(SESSION_TITLE), by: '指定标题:' + SESSION_TITLE, exactOnly: true });
      if (!SESSION_ID) {
        for (let ti = 0; ti < TARGETS.length; ti++) want.push({ n: norm(TARGETS[ti]), by: '候选名:' + TARGETS[ti], exactOnly: false });
      }
      return want;
    };
    const findBest = (relaxed) => {
      // 2026-12-02：有会话 id 就只按 data-row-key 找行 —— 不碰标题、不碰候选名，
      //   否则会点到同前缀的别的会话（这是「重启后主会话换人」的直接原因之一）。
      if (SESSION_ID) {
        const byId = rowById(SESSION_ID);
        return byId ? { el: byId, by: '会话 id' } : null;
      }
      // ★2026-11-20 快路径★：会话行（[aria-selected]/[data-session-id]/treeitem）通常只有几十个，
      //   先在行里精确找；命中就直接返回，不再扫全文档（以前每次都把 div/span 全捞一遍，聊天长了就卡）。
      try {
        const rows = document.querySelectorAll('[aria-selected],[data-session-id],[role="treeitem"]');
        if (rows.length) {
          const want = wantList();
          for (let w = 0; w < want.length; w++) {
            const W = want[w];
            if (!W.n) continue;
            let best = null, bestKey = Infinity;
            for (let i = 0; i < rows.length; i++) {
              const e = rows[i];
              if (isGroupHead(e)) continue;               // 分组头只展开，不当作会话
              const raw = rowTitle(e);
              if (!raw || raw.length > 160) continue;
              const n = norm(raw);
              if (!n) continue;
              const exact = (n === W.n);
              if (!exact) {
                if (W.exactOnly) continue;
                if (n.indexOf(W.n) < 0 || n.length > 240) continue;
              }
              const key = (exact ? 0 : 1e5) + n.length;
              if (key < bestKey) { bestKey = key; best = { el: e, by: (exact ? '完全相等 · ' : '包含 · ') + W.by }; }
            }
            if (best) return best;
          }
        }
      } catch (e) { window.__pinErr = e; }
      // 全文档候选（排除聊天内容区；含"可点/可读"的常见节点）
      // relaxed=true 时不再排除聊天区：只在"严格找一遍没找到"时才用，保证绝不出现"一个都找不到"
      let all;
      try {
        all = document.querySelectorAll('div,button,span,a,li,p,[role="option"],[role="button"],[role="treeitem"],[aria-selected],[data-session-id]');
      } catch (e) { return null; }
      const cand = [];
      for (let i = 0; i < all.length; i++) {
        const e = all[i];
        try {
          const rowLike = isRowLike(e) || isRowLike(clickTarget(e));
          if (!relaxed && !rowLike && inChat(e)) continue;   // 聊天内容区：默认不点
          const raw = readText(e);
          if (!raw || raw.length > 160) continue;
          const n = norm(raw);
          if (!n) continue;
          const target = clickTarget(e);
          if (isGroupHead(target)) continue;            // 分组头：只用于展开分组，不当作会话
          cand.push({ el: e, t: raw, n: n, rank: rowLike ? 0 : 1 });
        } catch (err) { wbWarn(err) }
      }
      if (!cand.length) return null;
      // ① 绑定标题 → ② 场景指定标题 → ③ 候选名；同一目标里"会话行优先、完全相等优先、文本越短越像行"
      const want = wantList();
      for (let w = 0; w < want.length; w++) {
        const W = want[w];
        if (!W.n) continue;
        let best = null, bestKey = Infinity;
        for (let i = 0; i < cand.length; i++) {
          const c = cand[i];
          const exact = (c.n === W.n);
          if (!exact) {
            if (W.exactOnly) continue;
            if (c.n.indexOf(W.n) < 0 || c.n.length > 240) continue;
          }
          const key = c.rank * 1e6 + (exact ? 0 : 1e5) + c.n.length;
          if (key < bestKey) { bestKey = key; best = c; }
        }
        if (best) return { el: best.el, by: (best.n === W.n ? '完全相等 · ' : '包含 · ') + W.by };
      }
      return null;
    };
    const brief = (e) => String((e && (rowTitle(e) || e.textContent)) || '').replace(/\\s+/g, ' ').trim().slice(0, 36);
    const listCands = () => {
      const seen = {}, out = [];
      try {
        // 只列会话行（诊断用）—— 以前把 div/li/button 也全捞一遍，纯展示信息不值这个扫描成本
        const els = document.querySelectorAll('[aria-selected],[data-session-id],[role="treeitem"]');
        for (let i = 0; i < els.length && out.length < 12; i++) {
          const e = els[i];
          if (inChat(e)) continue;
          if (isGroupHead(e)) continue;
          const t = rowTitle(e);
          if (!t || t.length > 40) continue;
          if (seen[t]) continue;
          seen[t] = 1; out.push(t);
        }
      } catch (err) { wbWarn(err) }
      return out;
    };
    // ★2026-11-20 诊断降耗★：这个函数以前每 4 秒跑一次，每次：全文档 findBest ×2 + innerText 两次
    //   （innerText 会强制整页同步重排）+ listCands 全扫描。现在：
    //   ① 已在目标会话上就不再 findBest；② 空会话/选工作区判断只在"没有聊天流"时用 textContent；
    //   ③ 候选列表 20 秒最多算一次；④ 整体 2 秒最多刷新一次（force 例外）。
    const refreshDiag = (hit, force) => {
      if (!force && Date.now() - (window.__pinDiagAt || 0) < 2000) return;
      window.__pinDiagAt = Date.now();
      const tNow = norm(titleOf());
      const bindNow = readBind();
      const hasFlowNow = (() => { try { return !!document.querySelector('[data-chat-flow],[data-phase]'); } catch (e) { return false; } })();
      const heroText = hasFlowNow ? '' : String((document.body && document.body.textContent) || '');
      const welcomeNow = heroText.indexOf('探索未至之境') >= 0 || heroText.indexOf('选择一个工作区开始') >= 0;
      // 有 sessionId 时"已钉住"只看 id；标题/候选名不再作数（人格场景所有会话同前缀，前缀匹配会误判）。
      const looksPinned = SESSION_ID
        ? (() => {
            const sid = selectedRowId();
            if (sid) return sid === String(SESSION_ID);
            const s0 = (() => { try { return readSel(); } catch (e) { return null; } })();
            return !!(s0 && s0.sessionId && String(s0.sessionId) === String(SESSION_ID)
              && (hasFlowNow || !welcomeNow || (SESSION_TITLE && tNow === norm(SESSION_TITLE))));
          })()
        : (!!tNow && (
            (bindNow && bindNow.title && tNow === norm(bindNow.title)) ||
            (SESSION_TITLE && tNow === norm(SESSION_TITLE)) ||
            (TARGETS || []).some(function (x) { const n = norm(x); return n && tNow.indexOf(n) >= 0; })
          ));
      const h = hit || (looksPinned ? null : (findBest(false) || findBest(true)));
      if (!looksPinned && Date.now() - (window.__pinCandsAt || 0) > 20000) {
        window.__pinCandsAt = Date.now();
        window.__pinCands = listCands();
      }
      window.__pinDiag = {
        targets: TARGETS,
        sessionTitle: SESSION_TITLE,
        sessionId: SESSION_ID,
        stored: (() => { const s = readSel(); return (s && s.sessionId) ? String(s.sessionId) : ''; })(),
        // 2026-11-17：换会话后新会话是 0 轮空会话，引擎把它画成 hero 页；
        //   宿主据此把"已绑定的空会话"认成正常态，别误报「未切到」。
        //   两个旗标分开：hero=「探索未至之境」；locked=输入框被锁成「选择一个工作区开始」。
        blankPage: heroText.indexOf('探索未至之境') >= 0,
        lockedPicker: heroText.indexOf('选择一个工作区开始') >= 0,
        // 2026-11-12：guest 写对了键但没法自己重载（侧栏隐藏、点不到行）⇒ 留信号让宿主重载
        needReloadAt: (window.__pinNeedHostReloadAt || 0),
        // 2026-11-12（P0）：引擎到底把「当前会话」存哪个键 —— 不一致时把这几个键名记进 server.log
        lsKeys: (() => { try { return Object.keys(localStorage).filter(function (k) { return /session|current|active/i.test(k); }).slice(0, 12); } catch (e) { return []; } })(),
        reloads: readReloads(),
        reloadMax: RELOAD_MAX,
        claim: (() => {
          const c = readClaim();
          return c ? (String(c.panel) + ' · ' + Math.round((Date.now() - Number(c.at || 0)) / 1000) + ' 秒前') : '';
        })(),
        claimFree: claimFree(),
        title: titleOf(),
        titleSrc: titleSrc(),
        matched: h ? brief(h.el) : '',
        by: h ? h.by : '',
        bound: bindNow,
        rows: (() => { try { return document.querySelectorAll('[aria-selected],[data-session-id],[role="treeitem"]').length; } catch (e) { return -1; } })(),
        clicked: !!window.__pinClickedAt,
        clickedAt: window.__pinClickedAt || 0,
        // 2026-12-01：钉住过一次就放手（用户之后在引擎左侧列表自己切会话）
        // 2026-12-02：只对 nativeSidebar 面板生效；普通 AI 面板恒 false（持续盯住）。
        free: !!pinDone,
        nativeSide: NATIVE_SIDE,
        cands: window.__pinCands || []
      };
    };
    refreshDiag(null);
    // 用渲染层独立标记（不能复用 __pinSet：主进程注入会先设它，会把这里的新逻辑顶掉）
    if (window.__pinSetR) return;
    window.__pinSetR = true;
    // 双保险：顺手占住 main.js 旧版脚本的标记位，让那份"扫全文档模糊点击"的老逻辑直接 return
    try { window.__pinSet = true; } catch (e) { wbWarn(e) }
    let last = 0;
    const reveal = (el) => {
      const hidden = [];
      let n = el.parentElement;
      while (n) {
        if (n.style && n.style.display === 'none') { hidden.push(n); n.style.display = ''; }
        n = n.parentElement;
      }
      return hidden;
    };
    const fire = (el) => {
      const o = { bubbles: true, cancelable: true, view: window };
      try { el.dispatchEvent(new PointerEvent('pointerdown', o)); } catch (_) { wbWarn(_) }
      try { el.dispatchEvent(new MouseEvent('mousedown', o)); } catch (_) { wbWarn(_) }
      try { el.dispatchEvent(new PointerEvent('pointerup', o)); } catch (_) { wbWarn(_) }
      try { el.dispatchEvent(new MouseEvent('mouseup', o)); } catch (_) { wbWarn(_) }
      try { el.dispatchEvent(new MouseEvent('click', o)); } catch (_) { wbWarn(_) }
    };
    const doClick = (hit) => {
      const c = hit.el.closest('button,[role="button"],[role="option"],[role="treeitem"],a,li') || hit.el;
      const hidden = reveal(c);
      fire(c);
      last = Date.now();
      window.__pinClickedAt = last;
      window.__pinLastHitTitle = rowTitle(c) || rowTitle(hit.el) || '';
      refreshDiag({ el: c, by: hit.by }, true);
      hidden.forEach(function (h) { h.style.display = 'none'; });
    };
    // 兜底：会话列表若被折叠/隐藏，虚拟列表可能因容器 0 尺寸而不渲染任何列表项（DOM 里找不到）
    // 处理：临时注入样式强制显示侧栏 → 等 React 渲染 → 点击 → 立刻恢复隐藏（用户看不到闪动）。
    // ⚠ 这条规则是实测有效的版本（display:flex + min-width:0）。上一版改成 position:fixed/visibility:hidden
    //   后虚拟列表不再渲染列表项 → 反而"一个会话都切不进去"，已回退，别再改。
    let forceTimes = 0, forceStyle = null;
    const forceShow = () => {
      if (forceStyle) return;
      try {
        forceStyle = document.createElement('style');
        forceStyle.textContent = '[data-side="sidebar"]{display:flex!important;min-width:0!important}';
        document.head.appendChild(forceStyle);
      } catch (e) { forceStyle = null; }
    };
    const forceHide = () => { try { if (forceStyle) { forceStyle.remove(); } } catch (e) { wbWarn(e) } forceStyle = null; };
    // 是否已经钉住：**有 sessionId 时只认 id**（选中行 data-row-key / 本分区存储），标题不再算数；
    //   2026-12-02 修：旧逻辑把候选名当"包含"匹配，而人格场景所有会话都叫「胡闹的大肥鱼 · …」
    //   ⇒ 面板停在私聊/群聊/旧对话上也会被当成"已钉住"，然后 pinDone 一锁，重启后看起来就像绑定自己换了。
    //   没有 id 的老配置才退回标题：绑定标题 / 指定标题完全相等，候选名才允许包含。
    // 画面证据：标题对 ≠ 画面已打开。2026-09-19 探针实测（全新分区 + 只写当前会话键）：
    //   document.title 已经是目标会话名、存储里也指向目标，但**画面仍是「探索未至之境 / 选择一个工作区开始」**
    //   （路由停在 / 没进会话）⇒ 旧判据会认为"已钉住"从而**永不修复**。所以必须再要一条画面证据。
    const hasFlow = () => { try { return !!document.querySelector('[data-chat-flow],[data-phase]'); } catch (e) { return false; } };
    const welcomeish = () => {
      try {
        // innerText 会强制整页同步重排（聊天页上很贵）⇒ 改用 textContent；本函数只在没有聊天流时才会被调用
        const b = (document.body && document.body.textContent) || '';
        return b.indexOf('探索未至之境') >= 0 || b.indexOf('选择一个工作区开始') >= 0;
      } catch (e) { return false; }
    };
    const titlePinned = () => {
      if (SESSION_ID) {
        const sid = selectedRowId();
        if (sid) return sid === String(SESSION_ID);
        // 侧栏没渲染（隐藏 / 虚拟列表）时退回本分区存储；仍要求画面不是欢迎页
        const stored = (() => { try { const s = readSel(); return (s && s.sessionId) ? String(s.sessionId) : ''; } catch (e) { return ''; } })();
        if (stored && stored === String(SESSION_ID)) {
          if (hasFlow() || !welcomeish()) return true;
          // 0 轮空会话在引擎里就是 hero 页（「探索未至之境」）：存储对、标题也对 ⇒ 正常态，
          //   不能再判"没钉上"去反复点行 / 重载。标题读不到时才交回下一轮。
          return !!(SESSION_TITLE && norm(titleOf()) === norm(SESSION_TITLE));
        }
        return false;
      }
      const t = norm(titleOf());
      if (!t) return false;
      let ok = false;
      const bind = readBind();
      if (bind && bind.title && t === norm(bind.title)) ok = true;
      if (!ok && SESSION_TITLE && t === norm(SESSION_TITLE)) ok = true;
      if (!ok) {
        for (let i = 0; i < TARGETS.length; i++) {
          const T = norm(TARGETS[i]);
          if (T && t.indexOf(T) >= 0) { ok = true; break; }
        }
      }
      if (!ok) return false;
      // 标题对上之后再看一眼画面：没有对话流、且还在欢迎/选工作区页 ⇒ 不算钉住（交给侧栏点击那条路）
      if (!hasFlow() && welcomeish()) return false;
      return true;
    };
    // 侧栏只渲染「当前会话所属工作区分组」的行，其他分组的行不在 DOM 里 →
    // 必须先把折叠的分组展开，目标会话行才会出现（这是「切场景钉不住」的根因）
    let expandedByUs = [];
    const collapsedGroups = () => {
      const out = [];
      const gs = document.querySelectorAll('[role="treeitem"][aria-expanded]');
      for (let i = 0; i < gs.length; i++) {
        if (gs[i].getAttribute('aria-expanded') === 'false' && expandedByUs.indexOf(gs[i]) < 0) out.push(gs[i]);
      }
      return out;
    };
    let tries = 0;
    // 2026-12-01（原生侧栏放开）：钉上过一次就放手 —— 之后用户用左侧会话列表自己切，
    //   不能再被脚本拉回 json 绑的那条（只有页面重载 / 换绑会话才会重新钉）。
    // 2026-12-02：这条「放手」只给 nativeSidebar 面板（程序开发）。普通 AI 面板的侧栏是藏起来的、
    //   用户根本没处切；它一旦被引擎/脚本带到别的会话，必须继续盯住并纠回来。
    let pinDone = false;
    const clickItem = () => {
      if (pinDone) return;
      // 隐藏场景（缓存里没在看的 stage）不折腾：钉会话只对看得见的面板有意义
      if (window.__kunActive === false) return;
      // 程序开发面板（nativeSidebar）：分区里已有当前会话就认它 —— 用户在左侧列表切到哪条就是哪条，
      //   不再按场景 json 往回拉（铁律 9：会话带项目走；json 只是没存储时的初始值）。
      if (NATIVE_SIDE) {
        const s0 = (() => { try { return readSel(); } catch (e) { return null; } })();
        if (s0 && s0.sessionId) {
          if (!pinDone) { pinDone = true; refreshDiag(null); }
          return;
        }
      }
      // 1. 用户正在本面板输入时不碰侧栏：下面的 doClick 是合成 pointerdown/mousedown/click
      //    （14486-14490），会把焦点从输入框挪走 —— 表现就是「打着字突然断」。2026-11-12 加。
      const ae = document.activeElement;
      if (ae && (ae.isContentEditable || /^(INPUT|TEXTAREA)$/.test(ae.tagName || '')
        || (ae.closest && ae.closest('[data-composer]')))) { refreshDiag(null); return; }
      // 解绑状态（场景里没给 id / 标题 / 候选名，也没有记住的绑定）→ 什么都不做：
      // 不点侧栏、不展开分组、不强制显隐，面板就停在当前会话，由用户自己选。
      if (!SESSION_ID && !SESSION_TITLE && !(TARGETS && TARGETS.length)) {
        const bU = readBind();
        if (!bU || !bU.title) { refreshDiag(null); return; }
      }
      // 「已钉住」只看**本面板画面**这一条证据（2026-09-19 三次定稿）。
      //   ⚠ 判"成没成"不能用存储值：一板一分区之后 dsh.sessions.current 确实是本面板自己的了，
      //   但"键写对了"不等于"应用已经切过去"（reload 尚未发生时两者必然不一致）⇒ 画面才是唯一判据。
      //   标题证据本身也有死角（应用停在空会话/欢迎页时 document.title 可能还没改），所以 titlePinned() 里
      //   额外要求「有对话流」或「不在欢迎页」——两条合起来才判到位。
      //   下面这个存储值只用于状态小字；写键之前要跟它比一次（见 ⓪）。
      const storedNow = (() => { try { const s = readSel(); return (s && s.sessionId) ? String(s.sessionId) : ''; } catch (e) { return ''; } })();
      if (titlePinned()) {            // 已在这个会话上 → 不再点击、不再折腾侧栏
        if (NATIVE_SIDE) pinDone = true;   // 只有原生侧栏面板才放手；普通面板继续盯住
        // 只在「当前标题 = 场景完整标题」时记绑定；有 id 时绝不把别的会话标题记成绑定
        // （旧版前缀匹配把「胡闹的大肥鱼 · 私聊 …」记进来过，会反过来劫持主会话）。
        try {
          const b0 = readBind();
          const cur = (titleOf() || '').trim();
          const remember = (!SESSION_ID || (SESSION_TITLE && norm(cur) === norm(SESSION_TITLE))) ? cur : '';
          if (remember && (!b0 || b0.title !== remember)) saveBind(remember);
        } catch (e) { wbWarn(e) }
        clearReloads();               // 到位即清零本面板的重载预算（本分区只有本面板，清零不会让对侧无限刷）
        dropClaim();                  // ★ 到位即让位：让另一个 AI 面板去改当前会话键（两边各一次就都到位）
        last = Date.now();
        refreshDiag(null);
        return;
      }
      if (Date.now() - last < 1500) return;
      // ① 精确 id 点行（最稳）：引擎会话行带 data-row-key="session:<id>"，点到目标行就是应用自己的
      //   导航，不需要改存储、不需要重载。2026-12-02 起不再按标题认人。
      if (SESSION_ID) {
        const idRow = rowById(SESSION_ID);
        if (idRow) { doClick({ el: idRow, by: '会话 id' }); forceHide(); return; }
      }
      // ⓪ 直达通道（写**本面板自己分区**的 dsh.sessions.current + reload 一次）★2026-09-19 三次定稿·重新启用★
      //   早先删掉它，是因为"两个面板共用 persist:harness、键只有一个值"⇒ 互抢 + 8 秒级对刷
      //   （用户实感「每隔一会跳一下刷新、一打字就断」）。
      //   现在每个带 sessionId 的面板有**自己的分区**（webview 的 panelPartition(meta)）⇒
      //   本面板写的键只有本面板读得到 ⇒ 互抢在结构上不可能 ⇒ 这条通道重新成为**首选**钉法。
      //   探针实测（<盘根>:\DSH\工具\probe-seed\，全新分区）：写目标 id + reload ⇒ 1.4 秒落在目标会话。
      //   预算：最多 RELOAD_MAX 次、两次之间隔 reloadGap()（sessionStorage 计数，跨 reload 存活，
      //   而且只在**本分区本面板**里，不会再被对侧清零）。用完就退回 ① 点侧栏会话行，不会无休止重载。
      //   ⚠ 判"到没到位"仍然只看本面板画面（titlePinned）—— 那是唯一可信的本面板状态；
      //     这里读键只用于判断"要不要写"，不用于判断"成没成"。
      // 2026-11-01 宿主反馈「每 3 秒自动刷新」⇒ 这里不再自动整页 reload：
      //   只给「未钉上」提示条，用户点它才刷新（手动 ⟳），避免面板自己不停重刷。
      const showPinNeedRefresh = () => {
        try {
          let tip = body.querySelector('.pin-need-refresh');
          if (!tip) {
            tip = document.createElement('div');
            tip.className = 'pin-need-refresh';
            tip.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:9999;max-width:420px;padding:10px 14px;' +
              'border:1px solid rgba(251,191,36,.65);background:rgba(32,24,8,.96);color:#fde68a;border-radius:var(--r-md, 10px);' +
              'font:13px/1.55 system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.45);cursor:pointer';
            tip.textContent = '⚠ 会话还没钉上（目标已写入，需刷新一次生效）· 点这里手动刷新';
            tip.title = '不会再自动刷新；点一下才刷新';
            tip.addEventListener('click', () => { try { location.reload(); } catch (e) { wbWarn(e) } });
            body.appendChild(tip);
          }
        } catch (e) { wbWarn(e) }
      };
      if (SESSION_ID) {
        const curSel = (() => { try { const s = readSel(); return (s && s.sessionId) ? String(s.sessionId) : ''; } catch (e) { return ''; } })();
        // 存储值不对 ⇒ 写目标 + 让宿主重载；存储值已对、但**选中行明确是别的会话**或画面明显是
        // 另一条会话（有标题、不是欢迎页），才允许兜底重载 —— 避免「键对、画面还没渲染」时反复刷新。
        const curRow = selectedRowId();
        const onOtherRow = !!curRow && curRow !== String(SESSION_ID);
        const drifted = curSel === String(SESSION_ID)
          && (onOtherRow || (tries >= 8 && !!titleOf() && !welcomeish()));
        if ((curSel !== String(SESSION_ID) || drifted) && readReloads() < RELOAD_MAX && (Date.now() - readReloadAt()) > reloadGap()) {
          bumpReloads();
          markReloadAt();
          if (writeSel(SESSION_ID)) {
            // 2026-11-12（P0：面板永远不切到 json 绑的会话）：侧栏在本面板是隐藏的（宽 0、无会话行），
            //   "按标题点行"这条路根本走不通；写对键后必须让**壳**帮本 webview 重载一次。
            //   这里只留信号，重载由宿主做（guest 里不再加第二处 location.reload，避免触发 check-injected 判据）。
            try { window.__pinNeedHostReloadAt = Date.now(); } catch (e) { wbWarn(e) }
            refreshDiag(null, true);   // 重载信号必须立刻可见（宿主下一轮读 __pinDiag 就要拿到）
            showPinNeedRefresh();
            return;
          }
        }
      }
      // 说明：走到这里只有一种情形 —— 标题还不像目标：可能应用还在加载（下一轮就好）、
      //   会话行还没渲染（下面会展开分组 / 临时显示侧栏）、或该会话 id 已失效（被归档/删除）。
      // ① 兜底：按标题在会话行里精确匹配（找不到时放宽再找一遍）
      let hit = findBest(false) || findBest(true);
      if (hit) { doClick(hit); forceHide(); return; }
      // 找不到会话行：逐个展开折叠的工作区分组（每轮展开一个，等 React 渲染下轮再找）
      const collapsed = collapsedGroups();
      if (collapsed.length) {
        expandedByUs.push(collapsed[0]);
        fire(collapsed[0]);
        refreshDiag(null);
        return;
      }
      // 分组都展开了仍找不到：侧栏被精简模式隐藏时虚拟列表可能整个不渲染 →
      // 临时让侧栏"有尺寸但不可见"，等渲染完再找（随后立刻恢复隐藏）。最多重试 6 轮。
      if (forceTimes < 6) {
        forceTimes++;
        forceShow();
        refreshDiag(null);
        setTimeout(() => {
          const h2 = findBest();
          if (h2) doClick(h2);
          forceHide();
        }, 900);
        return;
      }
      refreshDiag(null);
    };
    setTimeout(clickItem, 1000);
    // 切场景后先用 1.5s 快节奏重试 20 次（尽快到位），之后 4s 常驻守着
    const fastTimer = setInterval(() => {
      if (window.__kunActive === false) return;
      clickItem();
      if (++tries >= 20) clearInterval(fastTimer);
    }, 1500);
    setInterval(() => { if (window.__kunActive === false) return; clickItem(); }, 4000);
    // 2026-11-20：原来的独立 4s refreshDiag 与上面的 clickItem（内部本来就会刷）重复，删掉；
    //   诊断刷新现在由 refreshDiag 自身按 2 秒节流。
    // 幂等标记 + 轻量 tick：宿主的常驻定时器只会调 __pinTick（点一次 + 刷一次诊断），
    // 不再每次重投整份脚本 —— 见脚本开头的守卫。webview 内部重载后 window 重置，这里会重新执行。
    window.__pinGen = GEN;
    window.__pinTick = () => {
      if (window.__kunActive === false) return;
      // 2026-12-01（会话带项目走 · 二次修）：钉住一次后 clickItem 整段让位 ⇒ __pinDiag 会定格在
      //   「钉住那一刻」，宿主读到的 stored 永远是旧会话（用户在左侧切了会话也看不出来，
      //   文件 / Git 面板自然不跟）。这里每拍只刷「当前会话」这三个字段，不扫 DOM（不跑
      //   findBest / listCands），6 秒一次的代价可忽略。
      try {
        if (window.__pinDiag) {
          const s = readSel();
          window.__pinDiag.stored = (s && s.sessionId) ? String(s.sessionId) : '';
          window.__pinDiag.free = !!pinDone;
          window.__pinDiag.title = titleOf();
        }
      } catch (e) { wbWarn(e) }
      if (pinDone) return;
      try { clickItem(); } catch (e) { wbWarn(e) }
    };

    // ---- 聊天滚动锚定：面板展开/收起（webview 视口变大变小）时稳住聊天内容 ----
    // 目的：展开瞬间不要"内容乱跳"。规则：原本贴底 → 展开后仍贴底；否则保持原阅读位置。
    (() => {
      if (window.__expandAnchor) return;
      window.__expandAnchor = true;
      const findScroller = () => {
        let n = document.querySelector('[data-chat-flow]') || document.querySelector('[data-phase]');
        while (n && n !== document.body) {
          try {
            const cs = getComputedStyle(n);
            if (n.scrollHeight - n.clientHeight > 40 && /(auto|scroll)/.test(cs.overflowY)) return n;
          } catch (e) { wbWarn(e) }
          n = n.parentElement;
        }
        return document.scrollingElement || document.documentElement;
      };
      window.addEventListener('resize', () => {
        const el = findScroller();
        if (!el) return;
        const wasBottom = (el.scrollHeight - el.scrollTop - el.clientHeight) < 48;
        const prevTop = el.scrollTop;
        requestAnimationFrame(() => {
          try {
            if (wasBottom) el.scrollTop = el.scrollHeight;   // 原来贴底 → 继续贴底
            else el.scrollTop = prevTop;                     // 否则维持原来的阅读位置
          } catch (e) { wbWarn(e) }
        });
      }, { passive: true });
    })();
  })();`;
  const HARNESS_FIX_JS = `(() => {
    // 2026-11-20 卡顿治理：同值不写 —— 以前每次 fix 都无条件 setProperty，属性写入本身会再触发
    //   MutationObserver（attributes+style），形成「写样式 → 监听器 → 再 fix」的自激循环。
    const setIf = (el, prop, val, imp) => {
      try {
        if (el.style.getPropertyValue(prop) === val && el.style.getPropertyPriority(prop) === (imp ? 'important' : '')) return;
        el.style.setProperty(prop, val, imp ? 'important' : '');
      } catch (e) { window.__kunErr = e; }
    };
    // 框架元素缓存：以前每秒跑一次 [style*="grid-template-columns"] 这个全文档子串选择器（很贵）。
    //   缓存后在「还是同一个节点且样式没被顶掉」时直接复用；React 换根节点或样式被重置才重新扫。
    const pick = () => {
      const c = window.__kunFixFrame;
      if (c && c.isConnected) {
        const cv = c.style.gridTemplateColumns || '';
        if (cv.indexOf('minmax(') >= 0) return c;
      }
      const all = document.querySelectorAll('[style*="grid-template-columns"]');
      // 2026-11-26：优先认 AppFrame 根（CSS Module 类名带 frame）。只有它是要压的三列框架；
      //   以前取第一个含 minmax 的元素，0.2.2 里可能先撞上别的内联 grid，压错了就是整片空白。
      for (let i = 0; i < all.length; i++) {
        if (String(all[i].className || '').indexOf('frame') < 0) continue;
        const vf = all[i].style.gridTemplateColumns || '';
        if (vf.indexOf('minmax(') >= 0) { window.__kunFixFrame = all[i]; return all[i]; }
      }
      for (let i = 0; i < all.length; i++) {
        const v = all[i].style.gridTemplateColumns || '';
        if (v.indexOf('minmax(') >= 0) { window.__kunFixFrame = all[i]; return all[i]; }
      }
      return null;
    };
    let WIDE = '';   // 铺满诊断（「1列 1354/1386px」），每次 fix 刷新
    const fix = () => {
      const f = pick();
      if (!f) return false;
      // 会话列铺满（三重法的 ①+②，见文件上方「会话列铺满」那段实测说明）：每次 fix 都重算一次，
      // React 重渲染把 max-width 顶回去也能在一秒内纠回来；顺带把实测宽度留给下面的诊断。
      try { WIDE = ${HARNESS_WIDE_PIN_JS}; } catch (e) { wbWarn(e) }
      // 2026-12-01 nativeSidebar：不压列定义、不做结构隐藏 —— 引擎三列原样，
      //   左侧会话列表（窄面板下是抽屉）才能真的展开；只保留下面的顶栏清理与铺满。
      const NATIVE_SIDE = ${JSON.stringify(NATIVE_SIDE)};
      const flow = f.querySelector('[data-chat-flow]') || f.querySelector('[data-phase]');
      if (!NATIVE_SIDE) {
        // 单轨道：配合下方结构隐藏，仅剩的中心列占满整个框架
        setIf(f, 'grid-template-columns', 'minmax(0, 1fr)', true);
        // ★列定义与子元素定位成对改★（2026-11-26 修）：0.2.2 的 AppFrame 三列是显式定位
        //   （.centerCol 写死 grid-column:2）。只压列定义时，它的 grid-column:2 会创建一条
        //   隐式 auto 列 —— 宽度由内容决定，会话列就塌成 ~380px 并贴到右边（用户截图那个形态）。
        //   这里把所有直接子元素归到第 1 列，中间列才真正吃满 1fr。幂等，每轮 fix 都重写一遍。
        {
          const fk = f.children;
          for (let i = 0; i < fk.length; i++) setIf(fk[i], 'grid-column', '1 / -1', true);
        }
        // 结构法：定位中心列（含聊天流/会话），隐藏框架其余非定位子元素（侧栏列/详情列）
        let center = null;
        if (flow) {
          let n = flow;
          while (n && n.parentElement && n.parentElement !== f) n = n.parentElement;
          if (n && n.parentElement === f) center = n;
        }
        // 保护：中心列未定位到就不做结构隐藏，避免整面板空白
        if (center) {
          const kids = f.children;
          for (let i = 0; i < kids.length; i++) {
            const c = kids[i];
            if (c === center) continue;
            let pos = 'static';
            try { pos = getComputedStyle(c).position; } catch (e) { wbWarn(e) }
            if (pos === 'absolute') continue;
            setIf(c, 'display', 'none', true);
          }
        }
        f.querySelectorAll('[data-side="sidebar"], [data-side="details"], [data-width-handle]').forEach(function (h) {
          setIf(h, 'display', 'none', true);
        });
      }
      // 会话顶栏 / 顶部工具条的清理只对「只显示聊天框」的老模式有意义；
      // native 下顶栏里有会话名与侧栏开关，藏了就没入口（2026-12-01）。
      if (!NATIVE_SIDE) {
        f.querySelectorAll('[data-phase]').forEach(function (r) {
          // ⚠ 这里以前还有一行「r.style.setProperty('--dsh-chat-content-width','100%','important')」，
          //   2026-09-20 第三波删掉：本版 [data-phase] 是连接状态小圆点按钮，不是会话相位容器，
          //   写在上面的宽度变量压根到不了会话列（实测列仍被 clamp 到 887px）。宽度改由
          //   文件上方 HARNESS_WIDE_PIN_JS 直接盖 [data-chat-flow] / [data-composer-card] 的 max-width
          //   并沿祖先链压变量——**不再依赖 [data-phase] 这个会跟着版本漂移的锚点**。
          // 隐藏不含聊天流的子元素（即会话顶栏；body 含 [data-chat-flow]，保留）
          const kids = r.children;
          let hasFlow = false;
          for (let j = 0; j < kids.length; j++) {
            if (kids[j].querySelector('[data-chat-flow]')) { hasFlow = true; break; }
          }
          if (!hasFlow) return;
          for (let j = 0; j < kids.length; j++) {
            const c = kids[j];
            if (c.querySelector('[data-chat-flow]')) continue;
            setIf(c, 'display', 'none', true);
          }
        });
        if (flow) {
          const sc = flow.parentElement;
          if (sc && sc.firstElementChild && sc.firstElementChild !== flow) {
            setIf(sc.firstElementChild, 'display', 'none', true);
          }
        }
      }
      return true;
    };
    fix();
    // ★幂等守卫（2026-09-20 第三波补）★：宿主会 dom-ready/did-finish-load 各投一次、之后连续 30 秒
    //   每 1.5 秒再投一次，不守卫就会攒出几十个 MutationObserver + 1 秒循环空转（pin_v3 那边踩过同一个坑，
    //   表现为面板小字周期乱跳 + 白扫 DOM）。现在：注入一次就 fix 一次（上面那行在守卫外），定时器只装一轮。
    // ★2026-11-20 卡顿治理★：observer 改为 350ms 合并触发（聊天流式输出时 childList 每秒几十次，
    //   以前每次都整轮 fix）；定时器 1s → 4s 只作保险；页面切到后台（隐藏场景）时整轮跳过。
    if (window.__kunActive === undefined) window.__kunActive = true;
    window.__kunSetActive = function (on) {
      window.__kunActive = !!on;
      // 唤醒时补一次：隐藏期间 React 可能已经重渲染过，回来先纠一次布局
      if (on && window.__kunScheduleFix) { try { window.__kunScheduleFix(); } catch (e) { window.__kunErr = e; } }
    };
    if (!window.__kunFixOn) {
      window.__kunFixOn = 1;
      let fixPending = false;
      const scheduleFix = () => {
        if (fixPending) return;
        fixPending = true;
        setTimeout(() => {
          fixPending = false;
          if (window.__kunActive === false) return;
          try { fix(); } catch (e) { window.__kunErr = e; }
        }, 350);
      };
      window.__kunScheduleFix = scheduleFix;
      try { new MutationObserver(scheduleFix).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] }); } catch (e) { wbWarn(e) }
      setInterval(() => { if (window.__kunActive === false) return; scheduleFix(); }, 4000);
    }
    // ---- 钉住「oa系统运维」会话：面板固定显示该会话，主窗口切换会话不跟随 ----
    // 2026-11-19 修：PIN_JS 必须在「返回 JSON 的 IIFE」里面执行。放在 IIFE 外面时，
    // executeJavaScript 的返回值是 PIN_JS（无 return）→ undefined → 宿主 JSON.parse 必抛（旧 P2-1）。
    ${HARNESS_PIN_JS}
    const all = document.querySelectorAll('[style*="grid-template-columns"]');
    const f2 = pick();
    const vals = [];
    for (let i = 0; i < all.length && i < 5; i++) vals.push(all[i].style.gridTemplateColumns);
    const rootEl = document.getElementById('root') || document.body;
    return JSON.stringify({
      found: !!f2,
      grid: f2 ? f2.style.gridTemplateColumns : '',
      grids: all.length,
      vals: vals,
      iframes: document.querySelectorAll('iframe').length,
      hasPhase: document.querySelectorAll('[data-phase]').length,
      hasChatFlow: document.querySelectorAll('[data-chat-flow]').length,
      wide: WIDE,   // 铺满实测：「1列 1576/1592px」= 铺满几列 · 列宽/可用宽（宿主把它显示在面板标题行）
      rootKids: rootEl ? rootEl.children.length : -1,
      title: document.title,
      url: location.href
    });
  })();
  `;

  const LIGHT_STATUS_JS = `(() => {
    const c = window.__kunFixFrame;
    return JSON.stringify({
      found: !!(c && c.isConnected && String(c.style.gridTemplateColumns || '').indexOf('minmax(') >= 0),
      grid: c ? c.style.gridTemplateColumns : '',
      wide: window.__wideTxt || '',
      hasChatFlow: (function () { try { return document.querySelectorAll('[data-chat-flow]').length; } catch (e) { return -1; } })(),
      title: document.title,
      url: location.href
    });
  })()`;
  // 2026-12-01：**会话带项目走**（只对写了 `sessionProjectFollow` 的面板开，目前只有 code-dev 的 cd-ai）。
  //   来源：引擎左侧列表点了哪条会话，本分区 `dsh.sessions.current` 就会写新的会话 id；
  //   壳拿这个 id 去 scene:sessions 里查它的 cwd —— 会话的 cwd 就是项目目录。
  //   同步三件事：① 写场景 json 的 pinTarget / repo（`scene:switch-project`，不动 sessionId）；
  //              ② 文件面板原地跳到项目根（`__kunFiles`）；③ Git 面板原地换仓库（`__kunGit`）。
  //   ⛔ 不重建场景 / 不重挂 AI 面板 —— 那会把聊天滚动和输入框一起清掉。
  //   2026-12-01 二次修（用户实测「切了项目会话，文件 / Git 面板全不动」）：
  //     ① 原来只在加载后**前 10 秒**的 injectFix 里读一次（hostTimer 10 秒就被 clear）⇒ 之后整个机制停摆。
  //        现在独立 2 秒轮询（followTimer），与 injectFix 解耦；
  //     ② 原来读 __pinDiag.stored，而钉住成功后 clickItem 立即让位、refreshDiag 不再刷新 ⇒ 读到的是旧会话。
  //        现在直接读本分区 localStorage 的当前会话（引擎写的就是它，最权威），__pinDiag 只用来判「钉会话放手没」。
  const FOLLOW = (meta && meta.sessionProjectFollow) || null;
  let lastFollowSid = '';
  let followBusy = false;
  const followWarned = {};      // 同一个没接入的目录只提示一次，别每切一条会话就弹
  const followTries = {};       // 会话索引还没落盘时（刚建的会话）给几拍机会，别一次就放弃
  const followSeatPin = {};     // sid → 最近一次登记「工位会话」用的 pin（项目正名优先，目录名兜底）
  let followPending = null;     // { sid, row, at }：钉会话还没放手时先记住解析结果，别每拍重读索引
  const normPath = (p) => String(p || '').replace(/[\\/]+/g, '\\').replace(/\\+$/, '').toLowerCase();
  // 只读「本分区当前会话」（约 100 字节），比读 __pinDiag 可靠：那份快照在钉住后会停更。
  const FOLLOW_PROBE_JS = `(() => {
    try {
      const s = JSON.parse(localStorage.getItem('dsh.sessions.current') || 'null');
      return JSON.stringify({
        stored: (s && s.sessionId) ? String(s.sessionId) : '',
        free: !!(window.__pinDiag && window.__pinDiag.free)
      });
    } catch (e) { return ''; }
  })()`;
  // 登记成「这个工位的会话」（2026-12-01）：不登记的话，这条会话在记忆回响那边查不到归属，
  // 会被当成「不属于任何场景」，只有一段最小身份 —— 而用户明明就是在程序开发里切过去的。
  // pin 用「项目正名」而不是目录名：记忆回响按 项目.json 的 name / aliases 认项目，目录名不一定对得上。
  const seatSession = async (sid, pin) => {
    const p = String(pin || '');
    if (followSeatPin[sid] === p) return;
    followSeatPin[sid] = p;
    try {
      const app = window.app || {};
      if (typeof app.sceneSeatSession === 'function') {
        await app.sceneSeatSession(meta.scenario, meta.id, sid, { pin: p });
      }
    } catch (e) { wbWarn(e) }
  };
  const followProjectOfSession = async (d) => {
    if (!FOLLOW || !d || followBusy) return;
    const sid = String(d.stored || '');
    if (!sid || sid === lastFollowSid) return;
    const app = window.app || {};
    if (typeof app.sceneSessions !== 'function' || typeof app.sceneSwitchProject !== 'function') return;
    followBusy = true;
    try {
      // 1. 这条会话在哪个目录（同一个 sid 的解析结果先记住：钉会话还没放手时会连判几拍）
      let row = (followPending && followPending.sid === sid) ? followPending.row : null;
      if (!row) {
        const r = await app.sceneSessions(meta.scenario, meta.id);
        row = ((r && r.ok && r.sessions) || []).filter((x) => String(x.id) === sid)[0];
        if (!row || !row.cwd) {
          // 刚建的会话，会话索引可能还没落盘：给 5 拍（约 10 秒）机会；还查不到就认怂，等下一次切换。
          // ⛔ 别在这里就把 lastFollowSid 记死 —— 那样一次查不到就永远不再跟这条了。
          followTries[sid] = (followTries[sid] || 0) + 1;
          if (followTries[sid] >= 5) lastFollowSid = sid;
          return;
        }
        delete followTries[sid];
        followPending = { sid: sid, row: row, at: Date.now() };
      }
      // 1b. 先按目录名登记一次（查不到项目正名时也能有个归属）；已经登记过正名的别再降级写一遍
      if (!followSeatPin[sid]) await seatSession(sid, row.dir);
      // 面板刚加载时拿到的第一条：钉会话脚本还没放手（free=false）就先别动项目 —— 它正在把面板
      // 收敛回 json 绑的那条，这会儿跟着走会把项目切来切去。等它钉住（free）再按「实际停在哪条」判一次；
      // 实在等不到（绑的会话没了 / 补丁没生效）就 8 秒后按现状判，别让文件 / Git 一直停在旧项目。
      // ⛔ 这里 return 时**不提交** lastFollowSid：下一拍还要用同一条会话接着判。
      const settled = !!d.free || !!(followPending && (Date.now() - followPending.at) > 8000);
      if (!lastFollowSid && !settled) return;
      lastFollowSid = sid;
      followPending = null;
      if (disposed) return;   // 期间用户切走了场景：别再往这个工位回写（面板已被回收）
      // 2. 已经是当前项目就不动
      const cur = await app.sceneProjects(meta.scenario, meta.id);
      const curRoot = cur && cur.ok && cur.current && cur.current.root;
      if (curRoot && normPath(curRoot) === normPath(row.cwd)) {
        // 同一个项目：把 seat 的 pin 修正成项目正名（目录名不一定等于项目名，别名也可能不同）
        await seatSession(sid, (cur.current && cur.current.name) || row.dir);
        return;
      }
      // 3. 写 pinTarget（只动定位，不动会话）
      const sw = await app.sceneSwitchProject(meta.scenario, meta.id, row.cwd);
      if (!sw || !sw.ok) {
        // 以前只在 needOnboard 时提示，其它失败（尤其 notListed）一声不响 ⇒ 用户只看到面板不动。
        if (!followWarned[row.cwd]) {
          followWarned[row.cwd] = true;
          const nm = row.dir || row.cwd;
          if (sw && sw.needOnboard) {
            window.__tbsToast('「' + nm + '」还没接入项目：文件 / Git 面板不跟。接入入口在 工作台控制台 → 功能台 → 项目', false, 9000);
          } else if (sw && sw.notListed) {
            window.__tbsToast('「' + nm + '」不在项目列表里：先在 工作台控制台 → 功能台 → 项目 接入，文件 / Git 面板才会跟着切', false, 9000);
          } else {
            window.__tbsToast('切项目失败，文件 / Git 面板没跟过去：' + ((sw && sw.err) || '原因未知'), true, 9000);
          }
        }
        return;
      }
      // 4. 两个面板原地跟过去（有就切，没有就算了，不阻塞）
      try {
        if (FOLLOW.files && window.__kunFiles && window.__kunFiles[FOLLOW.files]) window.__kunFiles[FOLLOW.files].open(row.cwd);
      } catch (e) { wbWarn(e) }
      // Git 只在后端真写了 repo 时才换（项目根不是 git 仓库 / 伞目录还没选子仓时后端按规矩不动）。
      // 没换也要让 Git 面板重读「当前项目」：它要在顶部显示「未选（grape 有 3 个仓）」并给出选择入口。
      const gitRoot = (sw.git && sw.git.changed) ? String(sw.git.root || '') : '';
      try {
        if (gitRoot && FOLLOW.git && window.__kunGit && window.__kunGit[FOLLOW.git]) {
          window.__kunGit[FOLLOW.git].setRepo(gitRoot);
        } else if (FOLLOW.git && window.__kunGit && window.__kunGit[FOLLOW.git]
          && typeof window.__kunGit[FOLLOW.git].refreshProject === 'function') {
          window.__kunGit[FOLLOW.git].refreshProject();
        }
      } catch (e) { wbWarn(e) }
      // 4b. 面板重建（⟳）是按 meta 重画的 ⇒ 内存里的 meta 一起跟上，否则用户点一次 ⟳
      //     Git 又回到旧仓库 / AI 面板又按旧 pinTarget 认项目（磁盘上的场景 json 已经是新的了）。
      try {
        if (Array.isArray(meta.pinTarget) && sw.project && sw.project.name) meta.pinTarget[0] = String(sw.project.name);
      } catch (e) { wbWarn(e) }
      try {
        const gid = String(FOLLOW.git || '').replace(/"/g, '\\"');
        const gm = gid ? document.querySelector('#grid .panel[data-panel-id="' + gid + '"]') : null;
        if (gitRoot && gm && gm.__meta && Object.prototype.hasOwnProperty.call(gm.__meta, 'repo')) gm.__meta.repo = gitRoot;
      } catch (e) { wbWarn(e) }
      // 4c. 项目已切过去 ⇒ seat 的 pin 换成项目正名（记忆回响据此挂项目薄卡 / 项目记忆）
      await seatSession(sid, (sw.project && sw.project.name) || row.dir);
      // 项目根不是 git 仓库 / 伞目录还没选子仓时后端不动 Git 面板（warnings 里记一条）—— 说清楚，别让人以为全跟了
      const noGit = (sw.warnings || []).some((w) => /不是 git 仓库|还没选用哪个/.test(String(w)));
      const gitRepos = (sw.git && Array.isArray(sw.git.repos)) ? sw.git.repos : [];
      const gitNote = !noGit ? '' : (gitRepos.length > 1
        ? '（Git 面板没跟：项目有 ' + gitRepos.length + ' 个仓，去 Git 面板顶部选一个）'
        : '（Git 面板没跟：不是 git 仓库）');
      window.__tbsToast('已跟着会话切到项目：' + ((sw.project && sw.project.name) || row.dir || row.cwd)
        + gitNote, false, noGit ? 8000 : 4000);
    } finally {
      followBusy = false;
    }
  };

  // 2 秒一拍：读「本分区当前会话」→ 变了就让项目 / 文件 / Git 跟过去。
  //   ⛔ 别塞回 injectFix：那条宿主定时器只在前 10 秒跑（之后被 clear），而用户切会话是随时的事。
  const followPoll = async () => {
    if (disposed || !FOLLOW || followBusy) return;
    if (!wv || typeof wv.executeJavaScript !== 'function') return;
    let d = null;
    try {
      const raw = await wv.executeJavaScript(FOLLOW_PROBE_JS);
      if (raw) d = JSON.parse(raw);
    } catch (e) { wbWarn(e); return; }   // webview 正在换页 / 还没加载好：下一拍再读，不算错
    if (!d || !d.stored) return;
    // 派发以「用户此刻在看的那条」为准：这条也跟着 2 秒轮询保鲜（injectFix 只在前 10 秒写它）
    try { (window.__panelSession || (window.__panelSession = {}))[meta.id] = String(d.stored); } catch (e) { wbWarn(e) }
    try { await followProjectOfSession(d); } catch (e) { wbWarn(e) }
  };

  const injectFix = async () => {
    // 2026-11-20：insertCSS 每次调用都会往页面里加一份同样规则（以前 30 秒内投 20 次 = 20 份），
    //   样式表越叠越多、选择器匹配越来越慢。现在每个页面只插一次；dom-ready（新页面）时复位。
    if (!cssDone) {
      try { await wv.insertCSS(HARNESS_CHAT_CSS); cssDone = true; } catch (e) { wbWarn(e) }
      if (WANT_BUBBLE) { try { await wv.insertCSS(HARNESS_BUBBLE_CSS); } catch (e) { wbWarn(e) } }
    }
    let simplify = '';
    let wideTxt = '';
    try {
      let r;
      if (!fixDone) {
        // 拖文件进对话窗口（幂等脚本，装上监听后重复执行只返回）
        try { await wv.executeJavaScript(HARNESS_DROP_JS); } catch (e) { wbWarn(e) }
        r = await wv.executeJavaScript(HARNESS_FIX_JS);
        fixDone = true;
      } else {
        // 已装过：只取轻量状态（约 1KB），不再每 2.5 秒重投一份含 PIN 的完整脚本
        r = await wv.executeJavaScript(LIGHT_STATUS_JS);
      }
      let info = null;
      // r 可能是 undefined（guest 侧脚本返回空）：JSON.parse(undefined) 只会刷一条无意义的报错
      if (r) { try { info = JSON.parse(r); } catch (e) { wbWarn(e) } }
      injectFails = 0;   // 这一轮注入成功，连续失败计数清零（injectWarned 保留：真坏过只报一次）
      if (info && info.found) simplify = '精简 ✓';
      else if (info) simplify = '等界面…';
      // 铺满实测（例 `铺满 1列 1576/1592px`）：两者只差十几像素（我们留的那 16px）就是铺开了；
      // 还差几百像素说明页面里没有 [data-chat-flow]（引擎换版了）——见文件上方「会话列铺满」。
      if (info && info.wide) { simplify += (simplify ? ' · ' : '') + '铺满 ' + info.wide; wideTxt = info.wide; }
    } catch (e) {
      // 首轮/换页首轮：guest 还没就绪，下一轮会重试 ⇒ 记 debug 不报 warn；
      // 连续 3 次都失败才按真错误报一次（之后不再刷）。
      injectFails += 1;
      if (injectFails >= 3 && !injectWarned) { injectWarned = true; wbWarn(e); }
      else if (injectFails < 3) { try { console.debug('[wv:inject] 首轮注入未就绪，稍后重试：' + ((e && e.message) || e)); } catch (err) { /* 可静默：调试输出本身失败，无副作用 */ } }
    }
    // 钉会话诊断：HARNESS_PIN_JS 每次注入都会刷新 window.__pinDiag，这里读回来显示在面板标题行
    let pinTxt = '钉会话: 检测中…';
    try {
      const d = await wv.executeJavaScript('window.__pinDiag || null');
      if (d && d.targets) {
        // 1. 2026-11-12（P0：面板永远不切到 json 绑的会话）：guest 侧已把「该显示哪条会话」写进分区键，
        //    但它自己没有可靠的切法（侧栏在本面板被隐藏，宽 0、无会话行）⇒ 由宿主重载本 webview 一次。
        //    每个 needReloadAt 只重载一次（时间戳去重），不会变成循环刷新。
        if (d.needReloadAt && d.needReloadAt !== lastPinReloadAt) {
          lastPinReloadAt = d.needReloadAt;
          try { if (window.app && window.app.diagLog) window.app.diagLog('[pin] reload panel; expected=' + (d.sessionId || '') + ' stored=' + (d.stored || '')); } catch (e) { wbWarn(e) }
          // 2026-12-02：读走就把 guest 侧信号清掉，避免下一次注入又把同一个时间戳当新请求；
          //   去重变量在 panel 作用域（见上方 lastPinReloadAt 声明）。
          try { await wv.executeJavaScript('window.__pinNeedHostReloadAt=0; "ok"'); } catch (e) { wbWarn(e) }
          try { wv.reload(); } catch (e) { wbWarn(e) }
        }
        const want = [String(d.sessionTitle || '')].filter(Boolean).concat(d.targets || []).join(' / ');
        const nz = (s) => String(s == null ? '' : s).toLowerCase().replace(/\s+/g, ' ').trim();   // ⚠ 保留空格：别把 'DSH 改造' 和 'DSH改造' 混成一个（同名孪生会话）
        // 面板当前显示的会话名（取自侧栏高亮行标题，权威）作为最终判据
        const live = String(d.title || '');
        const liveN = nz(live);
        // 2026-12-02（修「重启后主会话换人」）：有 sessionId 时，标题命中不再单独算数 ——
        //   人格场景所有会话都叫「胡闹的大肥鱼 · …」，前缀一致会把私聊/群聊/旧对话误报成"已钉"。
        const idOk = !d.sessionId || String(d.stored || '') === String(d.sessionId);
        const okName = (!!d.sessionTitle && liveN === nz(d.sessionTitle)) ||
          (!d.sessionId && (d.targets || []).some(t => { const tn = nz(t); return tn && liveN.indexOf(tn) >= 0; }));
        const boundOk = !!(d.bound && d.bound.title && liveN === nz(d.bound.title)
          && (!d.sessionTitle || nz(d.bound.title) === nz(d.sessionTitle)));
        const ok = (boundOk || okName) && idOk;
        // 2026-11-12（P0 自检）：期望 sessionId 与面板实际用的（分区存储）不一致就明说，别静默显示别的会话
        if (!idOk && d.sessionId) {
          try { if (window.app && window.app.diagLog) window.app.diagLog('[pin] mismatch expected=' + d.sessionId + ' stored=' + (d.stored || '') + ' partition=' + (wv.getAttribute('partition') || '') + ' lsKeys=' + ((d.lsKeys || []).join(','))); } catch (e) { wbWarn(e) }
        }
        const unbound = !d.sessionId && !d.sessionTitle && !(d.targets || []).length && !(d.bound && d.bound.title);
        // 2026-11-17：0 轮空会话在引擎里就是 hero 页 —— 存储里指向的正是本面板的会话时，这是**正常态**，
        //   不能再显示「未切到」（用户会以为面板坏了）。真正没切到 = 存储不一致或指向的是别的会话行。
        const storedMatch = !!d.sessionId && String(d.stored || '') === String(d.sessionId);
        const emptyOk = !ok && !boundOk && idOk && storedMatch && !!d.blankPage && !d.lockedPicker;
        // 空会话页但输入框还被锁成「选择一个工作区开始」⇒ 引擎里的工作区兜底没生效（补丁丢了 / 没重启整壳）
        const lockedOk = !ok && !boundOk && idOk && storedMatch && !!d.lockedPicker;
        pinTxt = unbound ? '○ 未绑定 · 面板自由选会话'
          : (d.free ? '○ 已放手 · 会话跟左侧列表走'
            : (boundOk ? '✓ 已钉绑定' : (ok ? '✓ 已钉'
            : (emptyOk ? '✓ 已绑定 · 空会话（可直接开聊）'
              : (lockedOk ? '⚠ 已绑定 · 但引擎还要选工作区（补丁/重启未生效）'
                : ('未切到 · ' + (live || '读不到当前会话')))))));
        if (unbound) diag.title = '该面板未绑定任何会话（场景 json 里没写 sessionTitle / sessionId / pinTarget）\n' +
          '面板停在它当前显示的会话上，不会被自动切换，也不再去找侧栏。\n' +
          '要重新绑定：给该面板补 sessionTitle + sessionId，再切一次场景即可（改了就会立刻生效）。';
        else diag.title = '该面板应对应的会话：' + want +
          '\n指定会话 id：' + (d.sessionId || '（未指定 · 靠标题匹配）') +
          '\n应用存储里的当前会话：' + (d.stored || '（空）') + (String(d.stored) === String(d.sessionId) && d.sessionId ? ' ✓ 一致' : '') +
          (d.sessionId ? ('\n会话自检：' + (idOk ? '期望 id 与存储一致 ✓' : ('不一致 ✗（期望 ' + d.sessionId + ' / 实际 ' + (d.stored || '空') + '）'))) : '') +
          (d.reloads ? ('\n直达通道残留计数 ' + d.reloads + ' 次（该通道已停用）') : '') +
          '\n面板当前显示的会话：' + (live || '（读不到）') + (d.titleSrc ? ('（来源：' + d.titleSrc + '）') : '') +
          (d.bound && d.bound.title ? ('\n已记住的会话标题：' + d.bound.title) : '\n已记住的会话标题：（无 · 首次按名字找）') +
          '\n界面可识别会话行/选中行数：' + (d.rows == null ? '未知' : d.rows) +
          (d.matched ? ('\n已定位到会话行：' + d.matched + '（' + d.by + '）') : '\n未定位到目标会话行（分组折叠或列表未渲染）') +
          (d.cands && d.cands.length ? ('\n界面里能看到的会话/行：' + d.cands.join(' ｜ ')) : '\n界面里能看到的会话/行：（读不到）') +
          (wideTxt ? ('\n会话列铺满：' + wideTxt + '（列宽 / 可用宽；只差十几像素＝已铺满，差几百＝没铺上，多半引擎换版了）') : '') +
          '\n\n点击此处 = 忘掉记住的标题，重新按会话名匹配';
      }
      // 2026-12-01：用户可能在左侧列表点了别的项目的会话 —— 让项目跟着会话走。
      //   ⛔ 这里不再调 followProjectOfSession：d 是 __pinDiag 快照（钉住后会停更，最多差 6 秒），
      //     拿它去切项目会把「刚切过去」又切回来。真源是 followPoll（2 秒一拍，直读本分区 localStorage）。
      //   把「本面板此刻的会话」记到全局，供派发弹窗取「派发方」。
      //   场景 json 里的 sessionId 是静态绑定值，用户切过会话后它就不代表现状了；
      //   派发若回退到静态值，回执会送到主会话而不是用户手上这条（见 ipc/dispatch.js 注释）。
      // d 可能是 null（guest 还没写出 __pinDiag）：这行在 if 块外，必须自带守卫，否则每轮刷 “reading 'stored'”
      try { (window.__panelSession || (window.__panelSession = {}))[meta.id] = String((d && d.stored) || ''); } catch (e) { wbWarn(e) }
    } catch (e) { wbWarn(e) }
    // 2026-12-01：标题行只留「真异常」；精简 / 铺满 / 已钉 / 气泡 全部进 ⋯ 菜单的诊断块。
    diagDetail = '状态：' + pinTxt + (diag.title ? '\n' + diag.title : '');
    if (simplify) diagDetail += '\n布局：' + simplify;
    if (wideTxt) diagDetail += '\n铺满：' + wideTxt;
    const diagWarn = /^(⚠|未切到|○ 未绑定)/.test(pinTxt);
    diag.textContent = diagWarn ? pinTxt : '';
    diag.style.display = diagWarn ? '' : 'none';
    // 气泡样式命中自检：选择器漂了会静默失效 —— 只进诊断块，不再占标题行
    if (WANT_BUBBLE) {
      try {
        const bd = await wv.executeJavaScript(BUBBLE_DIAG_JS);
        if (bd) diagDetail += '\n气泡自检：' + bd;
      } catch (e) { wbWarn(e) }
    }
  };
  // 主进程那条通道：只用来截图 + 写日志，便于排查「注入成功但界面没变」。
  // ⚠ 2026-12-01 收敛：布局 CSS / 修复 JS 的唯一真源就是本文件这两份常量（按 nativeSidebar 分流），
  //   主进程那份副本已经删掉 —— 它以前按老规矩压单列、藏侧栏，把引擎左列盖回去（左侧列表「展开不了」）。
  //   ⛔ 别再往 main.js 塞第二份布局注入。
  const mainInject = () => {
    try {
      if (!wv || !wv.getWebContentsId) return;
      const id = wv.getWebContentsId();
      if (id === -1 || typeof window.app.injectHarnessPanel !== 'function') return;
      window.app.injectHarnessPanel(id, '面板 ' + meta.id + (NATIVE_SIDE ? '（原生侧栏）' : '') + ' 布局已注入');
    } catch (e) { wbWarn(e) }
  };

  // 2026-11-17（「启动后显示『引擎尚未就绪』，要点一次『重新加载』才正常」）：
  //   引擎冷启动实测 60–70s（pnpm 兜底入口），而 harness:ready 广播时 token 往往还没打印出来
  //   ⇒ 面板第一次渲染必然撞在「没就绪」上。从前这里写完一行提示就 return、什么都不再试，
  //   只能靠人点一次「重新加载」。现在两条自动通道都不依赖用户：
  //     ① harness:ready 广播一到立刻重来（不等轮询）；
  //     ② 自己短轮询兜底（间隔 1.5s，最长 3 分钟；超时才提示看 server.log 并留手动「重试」）。
  const WAIT_RETRY_MS = 1500;         // 未就绪时的自动重试间隔
  const WAIT_MAX_MS = 180000;         // 自动重试上限（冷启动 70s 量级留足余量）
  let waitTimer = null;
  let waitSince = 0;
  let waitText = '';
  let unhookReady = null;
  let loading = false;                // 串行化：自动重试 / 手动点「重试」不并发建两份 webview
  const clearWait = () => { if (waitTimer) { clearTimeout(waitTimer); waitTimer = null; } };
  const retryBtn = el('button', 'file-refresh', '🔄 重试');
  retryBtn.title = '立刻再问一次引擎是否就绪（一般不用点，界面会自己进来）';
  retryBtn.addEventListener('click', () => {
    if (loading) return;            // 正在问引擎（一次最多 10s），别并发再发一次
    clearWait();
    waitSince = 0;
    waitText = '';
    msg.textContent = '正在加载对话窗口…';
    load();
  });
  const paintWait = (text) => {
    if (text !== waitText) { msg.textContent = text; waitText = text; }
    if (retryBtn.parentNode !== msg) msg.appendChild(retryBtn);
  };
  // 就绪广播在 preload 里是持久监听（没有退订）⇒ 全局只挂一个，各面板把自己的「重来」登记/摘除。
  const readyHook = window.__harnessReadyHook || (window.__harnessReadyHook = { subs: {}, installed: false, seq: 0 });
  const hookReady = (fn) => {
    const key = String(meta.id || 'harness') + ':' + (readyHook.seq = (readyHook.seq || 0) + 1);
    readyHook.subs[key] = fn;
    if (!readyHook.installed) {
      readyHook.installed = true;
      try {
        if (window.app && typeof window.app.onHarnessReady === 'function') {
          window.app.onHarnessReady(() => {
            Object.keys(readyHook.subs).forEach((k) => {
              try { readyHook.subs[k](); } catch (e) { wbWarn(e) }
            });
          });
        }
      } catch (e) { wbWarn(e) }
    }
    return () => { try { delete readyHook.subs[key]; } catch (e) { wbWarn(e) } };
  };
  const scheduleRetry = (delay) => {
    if (disposed) return;
    clearWait();
    if (!waitSince) waitSince = Date.now();
    if (Date.now() - waitSince > WAIT_MAX_MS) {
      paintWait('引擎启动超时：已等 ' + Math.round((Date.now() - waitSince) / 1000) + ' 秒仍未就绪 · 可点「重试」，或看 外壳\\server.log');
      return;
    }
    waitTimer = setTimeout(() => { waitTimer = null; load(); }, delay);
  };

  const load = async () => {
    if (disposed || loading) return;
    loading = true;
    try {
      // 1. 等引擎（端口通 ≠ token 到手）：面板可能在引擎冷启动期间就被画出来
      const ready = await waitHarnessReady();
      if (disposed) return;
      if (!ready) {
        // 2a. 没就绪 ⇒ 登记「就绪广播一到就重来」+ 定时兜底，不再停成死页面等人点「重新加载」
        if (!unhookReady) unhookReady = hookReady(() => { scheduleRetry(0); });
        // 引擎当前阶段（init/check/spawn/wait/ready/error）由主进程给：区分「还在启动」和「就绪但 token 没到」
        let st = '';
        try { const v = await window.app.bootState(); st = (v && v.stage) || ''; } catch (e) { st = ''; }
        if (disposed) return;
        if (st === 'error') paintWait('引擎启动失败 · 可点「重试」重试启动，或看 外壳\\server.log');
        else if (st === 'ready') paintWait('引擎已就绪，正在等 token（到手后自动进入，不用点）…');
        else paintWait('引擎正在启动，界面就绪后自动进入…');
        scheduleRetry(WAIT_RETRY_MS * (st === 'error' ? 2 : 1));
        return;
      }
      // 2b. 就绪了 ⇒ 撤掉等待通道，避免后续广播再触发一次重复加载
      clearWait();
      waitSince = 0;
      waitText = '';
      if (unhookReady) { try { unhookReady(); } catch (e) { wbWarn(e) } unhookReady = null; }
      // 3. 拿到带 token 的地址后才挂 webview
      const url = await window.app.getHarnessUrl();
      body.innerHTML = '';
      wv = document.createElement('webview');
      wv.className = 'harness-wv';
      // ⚠ 分区策略（2026-09-19 三次定稿·探针实测）：**带 sessionId 的面板一板一分区**（panelPartition）。
      //   探针证据（<盘根>:\DSH\工具\probe-seed\，隐藏 Electron + 真引擎 + 全新分区）：
      //   写入 dsh.sessions.current = 目标 id 后 reload ⇒ 1.4 秒即落在目标会话（标题、正文全对）。
      //   旧注释"独立分区会卡在欢迎页"是误判（当时快照取太早）；但旧注释另一半是对的：
      //   共用分区时"写键 + reload"必然互抢 ⇒ 那才是 2026-09-19「每隔一会跳一下刷新」的真因。
      //   ⇒ 现在两者合起来用：分区私有 + 各自写自己的键，既确定又不互抢。
      //   没带 sessionId 的面板仍然退回 soloHarnessPartition()（主窗口 = persist:harness，与主标签同分区）。
      wv.setAttribute('partition', panelPartition(meta));
      wv.setAttribute('allowpopups', '');
      wv.addEventListener('dom-ready', () => {
        cssDone = false;
        fixDone = false;
        // guest 里 window 重置后默认是"运行中"：把宿主侧的暂停标记清掉，下一轮 park sync 会重新下发当前状态
        wv.__kunRunState = undefined;
        injectFix();
      });
      wv.addEventListener('did-finish-load', injectFix);
      // 主进程通道 + 宿主定时兜底：加载后前 10 秒每 2.5 秒重注入（dom-ready/did-finish-load 已各投一次）。
      //   主进程那条只跟 webContents 走一次（截图/建 CSS 已在主进程按时间限流，没必要每轮都问）。
      let mainInjectedId = -1;
      hostTimer = setInterval(() => {
        if (disposed) return;
        if (!wv || !wv.getWebContentsId) return;
        const idNow = wv.getWebContentsId();
        if (idNow === -1) return;
        if (idNow !== mainInjectedId) { mainInjectedId = idNow; mainInject(); }
        injectFix();
      }, 2500);
      setTimeout(() => { if (hostTimer) clearInterval(hostTimer); }, 10000);
      // 常驻钉住（2026-11-20）：不再每 5 秒重投整份 ~20KB 脚本，改成 6 秒调一次页面里已装的 __pinTick；
      //   整份重投降为 60 秒一次兜底（webview 内部真重载后 window 重置，需要它把脚本重新装回去）。
      pinTimer = setInterval(() => {
        if (disposed) return;
        try { if (wv && wv.executeJavaScript) wv.executeJavaScript('window.__pinTick && window.__pinTick(), 0').catch(function () { }); } catch (e) { wbWarn(e) }
      }, 6000);
      pinFullTimer = setInterval(() => {
        if (disposed) return;
        try { if (wv && wv.executeJavaScript) wv.executeJavaScript(HARNESS_PIN_JS + '\n' + HARNESS_DROP_JS).catch(function () { }); } catch (e) { wbWarn(e) }
      }, 60000);
      wv.setAttribute('src', url);
      body.appendChild(wv);
    } catch (e) {
      msg.textContent = '加载失败：' + (e && e.message || e);
    } finally {
      loading = false;
    }
  };
  load();
  // 2 秒一拍跟上「用户在引擎左侧切了会话」（只有写了 sessionProjectFollow 的面板才开，见上方 followPoll）
  if (FOLLOW) followTimer = setInterval(() => { followPoll(); }, 2000);
  // 场景切换清理：停止注入定时器（webview DOM 由 loadScenario 统一移除）
  return () => {
    disposed = true;
    clearWait();
    if (unhookReady) { try { unhookReady(); } catch (e) { wbWarn(e) } unhookReady = null; }
    if (hostTimer) clearInterval(hostTimer);
    if (followTimer) clearInterval(followTimer);
    if (pinTimer) clearInterval(pinTimer);
    if (pinFullTimer) clearInterval(pinFullTimer);
    if (switchCleanup) { try { switchCleanup(); } catch (e) { wbWarn(e) } }
    if (railCleanup) { try { railCleanup(); } catch (e) { wbWarn(e) } }
    // ⋯ 菜单：监听挂在 document、卡片挂在 body，面板销毁要一起摘，否则切场景越攒越多
    try { document.removeEventListener('pointerdown', onMoreDown, true); } catch (e) { wbWarn(e) }
    try { document.removeEventListener('keydown', onMoreKey, true); } catch (e) { wbWarn(e) }
    try { if (moreMenu.parentNode) moreMenu.parentNode.removeChild(moreMenu); } catch (e) { wbWarn(e) }
    try { if (window.__railRefresh) delete window.__railRefresh[String(meta.id)]; } catch (e) { wbWarn(e) }
  };
};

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
