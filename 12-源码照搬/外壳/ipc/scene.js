// ipc/scene.js —— 由 工具\ipc-split.mjs 从 main.js 搬出（2026-11-27 · M2 第四刀）
//
// 只负责「把 IPC 通道接到 service 上」；service 实例、常量、日志一律经 ctx 进来，
// ⛔ 不 require('../main')（会循环），⛔ 不在这里 new 任何 service（退出清理要拿同一个对象）。
// 搬出的通道：scenarios:list scenario:get scene:projects scene:switch-project scene:project-git-repo scene:add-project scene:project-save scene:project-unregister scene:sessions scene:new-session scenes:order:get scenes:order:set scene:cfg:list scene:cfg:read scene:cfg:save scene:abil:list scene:abil:all scene:abil:find scene:active

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain
  const path = require('path');
  const { dialog } = require('electron');
  const listScenarios = ctx.listScenarios;
  const getScenario = ctx.getScenario;
  const projectSwitchSvc = ctx.projectSwitchSvc;
  const runOnboardProject = ctx.runOnboardProject;
  const windowOfEvent = ctx.windowOfEvent;
  const getMainWindow = ctx.getMainWindow;
  const sessNorm = ctx.sessNorm;
  const sessAll = ctx.sessAll;
  const sessArchived = ctx.sessArchived;
  const sessCwdOf = ctx.sessCwdOf;
  const sessPanelOf = ctx.sessPanelOf;
  const fs = ctx.fs;
  const log = ctx.log;
  const warnOnce = ctx.warnOnce;
  const sessStamp = ctx.sessStamp;
  const sessionCreate = ctx.sessionCreate;
  const SCENE_ORDER_FILE = ctx.SCENE_ORDER_FILE;
  const readSceneTabOrder = ctx.readSceneTabOrder;
  const saveSceneTabOrder = ctx.saveSceneTabOrder;
  const sceneCfgSvc = ctx.sceneCfgSvc;
  const sceneAbilSvc = ctx.sceneAbilSvc;
  const sceneCardOf = ctx.sceneCardOf;
  const ACTIVE_SCENE_FILE = ctx.ACTIVE_SCENE_FILE;
  // 2026-12-07（性能体检 P1-3）：当前场景.json 的读写改异步；读-改-写必须串行，
  //   否则连续切场景时两次读会拿到同一份旧 seats，后写覆盖先写（同步时代天然串行）。
  const fsp = fs.promises;
  let sceneWriteChain = Promise.resolve();
  function withSceneLock(fn) {
    const run = sceneWriteChain.then(fn, fn);
    sceneWriteChain = run.catch(function () {});
    return run;
  }
  async function pathExists(p) {
    try { await fsp.access(p); return true; } catch (e) { return false; }
  }
  let sceneTmpSeq = 0;
  async function writeJsonAtomic(file, value) {
    const tmp = file + '.tmp-' + process.pid + '-' + (++sceneTmpSeq);
    await fsp.writeFile(tmp, JSON.stringify(value, null, 2), 'utf8');
    try { await fsp.rename(tmp, file); }
    catch (e) {
      if (e && (e.code === 'EEXIST' || e.code === 'EPERM')) {
        await fsp.unlink(file).catch(function () {});
        await fsp.rename(tmp, file);
      } else {
        await fsp.unlink(tmp).catch(function () {});
        throw e;
      }
    }
  }
  // ↓↓↓ 以下语句从 main.js 原样搬出，改动请回原注释核对语义
  ipcMain.handle('scenarios:list', () => listScenarios());
  ipcMain.handle('scenario:get', (e, id) => getScenario(id));
  ipcMain.handle('scene:projects', (e, scene, panelId) => {
    try { return projectSwitchSvc.list(String(scene || ''), String(panelId || '')); }
    catch (ex) { return { ok: false, err: '项目列表读取失败：' + String((ex && ex.message) || ex) }; }
  });
  // 伞目录项目（grape）选子仓（2026-12-03）：记进 项目.json 的 gitRepo + 把场景里 Git 面板的 repo 换过去
  ipcMain.handle('scene:project-git-repo', (e, scene, panelId, repo) => {
    try { return projectSwitchSvc.setGitRepo(String(scene || ''), String(panelId || ''), String(repo || '')); }
    catch (ex) { return { ok: false, err: '切换仓库失败：' + String((ex && ex.message) || ex) }; }
  });
  ipcMain.handle('scene:switch-project', async (e, scene, panelId, root) => {
    const sid = String(scene || ''), pid = String(panelId || ''), wantRoot = String(root || '');
    let r;
    try { r = projectSwitchSvc.switchTo(sid, pid, wantRoot); }
    catch (ex) { return { ok: false, err: '切换失败：' + String((ex && ex.message) || ex) }; }
    if (!r || r.ok || !r.needOnboard) return r;
    // 这个目录还没登记（项目.json 里没有）⇒ 先接入（只建项目记忆 + 写 pinTarget，不建会话），成功后再切一次
    const on = await runOnboardProject(r.root || wantRoot);
    if (!on.ok) return { ok: false, err: on.err, log: on.log };
    try { r = projectSwitchSvc.switchTo(sid, pid, r.root || wantRoot); }
    catch (ex) { return { ok: false, err: '接入成功但切换失败：' + String((ex && ex.message) || ex), log: on.log }; }
    return Object.assign({ onboarded: true, log: on.log }, r);
  });
  ipcMain.handle('scene:add-project', async (e, scene, panelId) => {
    const win = windowOfEvent(e) || getMainWindow();
    if (!win) return { ok: false, err: '没有窗口' };
    let pick;
    try {
      pick = await dialog.showOpenDialog(win, {
        title: '选择要接入「程序开发」的项目目录',
        buttonLabel: '接入这个目录',
        properties: ['openDirectory']
      });
    } catch (ex) { return { ok: false, err: '打开目录选择框失败：' + String((ex && ex.message) || ex) }; }
    if (!pick || pick.canceled || !pick.filePaths || !pick.filePaths.length) return { ok: false, canceled: true };
    const root = pick.filePaths[0];
    const sid = String(scene || ''), pid = String(panelId || '');
    // 已经登记过的目录直接切：切项目只换 pinTarget，会话一个字节都不动，所以不存在「建第二条会话」；
    // 没登记过的目录（项目.json 里没有）走接入：只补项目记忆 + 写 pinTarget。
    let first = null;
    try { first = projectSwitchSvc.switchTo(sid, pid, root); } catch (ex) { first = { ok: false, err: String((ex && ex.message) || ex) }; }
    if (first && first.ok) return first;
    if (first && !first.needOnboard && !first.notListed) return first;
    const on = await runOnboardProject(root);
    if (!on.ok) return { ok: false, err: on.err, log: on.log };
    let r;
    try { r = projectSwitchSvc.switchTo(sid, pid, root); }
    catch (ex) { return { ok: false, err: '接入成功但切换失败：' + String((ex && ex.message) || ex), log: on.log }; }
    return Object.assign({ onboarded: true, log: on.log }, r);
  });
  // 项目登记的增改删（2026-11-30）：原来只有「＋ 接入」一条路，改名 / 别名 / 路径 / 取消登记都只能手改 项目.json
  ipcMain.handle('scene:project-save', (e, req) => {
    try { return projectSwitchSvc.saveProject(req || {}); }
    catch (ex) { return { ok: false, err: '保存项目失败：' + String((ex && ex.message) || ex) }; }
  });
  ipcMain.handle('scene:project-unregister', (e, req) => {
    try { return projectSwitchSvc.unregister(req || {}); }
    catch (ex) { return { ok: false, err: '取消登记失败：' + String((ex && ex.message) || ex) }; }
  });
  ipcMain.handle('scene:sessions', (e, scene, panelId) => {
    const { sc, panel } = sessPanelOf(scene, panelId);
    if (!panel) return { ok: false, err: '场景里没有面板「' + String(panelId || '') + '」（场景：' + String(scene || '') + '）' };
    const all = sessAll();
    const cwd = sessCwdOf(panel, all);
    const archived = sessArchived();
    const sceneName = String((sc && (sc.name || sc.id)) || scene || '');
    // 归属判定：主会话永远在表里；其余必须「同 cwd + 标题属于本场景」。
    // 为什么不能只按 cwd：6 个单场景面板的 cwd 都是同一个「工作区」，只按 cwd 会把人格会话、
    // 别的场景的会话一起端上来 ⇒ 场景身份当场失效。标题归属 = `<场景名>` 或 `<场景名>-…`
    // （新建临时会话就按 `<场景名>-临时-<用途>-<MMDDHHmm>` 命名，见 scene:new-session）。
    const owned = (t) => {
      // 归档名形如「已归档 · <原标题> · 2026-11-30 2140」：去掉前后缀再判归属，
      // 否则归档后的会话会从列表里消失（人格场景的「已归档」折叠区就靠这一条）。
      const s = String(t || '')
        .replace(/^已归档\s*·\s*/, '')
        .replace(/\s*·\s*\d{4}-\d{2}-\d{2}\s+\d{4}\s*$/, '');
      if (!sceneName) return false;
      return s === sceneName || s.indexOf(sceneName + '-') === 0;
    };
    // 2026-11-30（用户口径：DSH 原生就是「目录 = 工作区，会话挂目录上」）：程序开发按目录认归属。
    //   原来要求「同 cwd + 标题以场景名开头」⇒ 按目录新建的会话在面板里看不见，等于把原生能力挡掉了。
    //   这里只排除 _临时 下的通道会话（QQ / 微信 / 飞书：一个聊天一条上下文，不属于项目）。
    const loose = String((sc && sc.id) || '') === 'code-dev';
    const rows = [];
    for (const s of all.values()) {
      const t = String(s.title || '');
      const isPrimary = String(s.id) === String(panel.sessionId || '');
      if (!isPrimary) {
        if (loose) {
          if (/_临时[\\/]/.test(String(s.cwd || ''))) continue;
        } else {
          if (sessNorm(s.cwd) !== sessNorm(cwd)) continue;   // 别的项目目录：不归这个面板
          if (!owned(t)) continue;                           // 别的场景的会话：绝不列出来
        }
      }
      rows.push({
        id: s.id,
        title: t || '(未命名)',
        primary: isPrimary,
        archived: archived.has(String(s.id)),
        temp: t.indexOf('-临时-') >= 0,
        at: s.at,
        // 2026-12-01：带上目录，前端按「目录 = 工作区」分组（DSH 原生心智）
        cwd: String(s.cwd || ''),
        dir: path.basename(String(s.cwd || '')) || ''
      });
    }
    // 主会话永远在表里（索引还没落到缓存时也要能显示「主」）
    if (panel.sessionId && !rows.some((r) => r.primary)) {
      rows.push({ id: String(panel.sessionId), title: String(panel.sessionTitle || '(主会话)'), primary: true, archived: false, temp: false, at: 0 });
    }
    // 排序：主会话置顶，其余按创建时间新→旧
    rows.sort((a, b) => (Number(b.primary) - Number(a.primary)) || (b.at - a.at));
    return { ok: true, cwd, scene: sceneName, sessions: rows, bound: { id: String(panel.sessionId || ''), title: String(panel.sessionTitle || '') } };
  });
  ipcMain.handle('scene:new-session', async (e, scene, panelId, purpose, opt) => {
    const { sc, panel } = sessPanelOf(scene, panelId);
    if (!panel) return { ok: false, err: '场景里没有面板「' + String(panelId || '') + '」' };
    const all = sessAll();
    // 2026-11-30（用户口径：DSH 原生「加一个目录 + 新建会话」）：允许指定工作目录。
    //   opt.dir = 直接用这个目录；opt.pickDir = 弹目录选择框（渲染层拿不到 dialog）。
    //   没选就还是本场景面板的目录（老行为，一个字节不变）。
    let picked = String((opt && opt.dir) || '');
    if (!picked && opt && opt.pickDir) {
      const win = windowOfEvent(e) || getMainWindow();
      if (!win) return { ok: false, err: '没有窗口' };
      let dlg;
      try {
        dlg = await dialog.showOpenDialog(win, {
          title: '选这条会话的工作目录',
          buttonLabel: '用这个目录',
          properties: ['openDirectory', 'createDirectory']
        });
      } catch (ex) { return { ok: false, err: '打开目录选择框失败：' + String((ex && ex.message) || ex) }; }
      if (!dlg || dlg.canceled || !dlg.filePaths || !dlg.filePaths.length) return { ok: false, canceled: true, err: '没选目录' };
      picked = dlg.filePaths[0];
    }
    const cwd = picked || sessCwdOf(panel, all);
    const sceneName = String((sc && (sc.name || sc.id)) || scene || '场景');
    // 标题即归属：`<场景>-临时-<用途>-<MMDDHHmm>`（桌宠/派发按标题认人，命名要可读可辨）
    const clean = String(purpose || '').replace(/[\r\n\t]+/g, ' ').replace(/[\\/:*?"<>|]/g, ' ').trim().slice(0, 24) || '临时';
    // 指定了目录 ⇒ 标题用目录名（认得出是哪个项目），重名才加序号
    const base = picked ? path.basename(picked) : (sceneName + '-临时-' + clean + '-' + sessStamp());
    // 同一分钟同用途再点一次 ⇒ 加序号，别造出两条同名会话（同名会让派发/桌宠认错人）
    let title = base, n = 1;
    while ([...all.values()].some((s) => String(s.title) === title)) { n += 1; title = base + '-' + n; }
    const r = await sessionCreate(title, cwd);
    if (!r.ok) return r;
    log('[scene:sessions] 新建临时会话「' + title + '」 ' + r.id + ' cwd=' + cwd);
    return { ok: true, id: r.id, title, cwd, log: r.log };
  });
  ipcMain.handle('scenes:order:get', async () => ({ saved: await pathExists(SCENE_ORDER_FILE), ids: readSceneTabOrder() }));
  ipcMain.handle('scenes:order:set', (e, ids) => saveSceneTabOrder(ids));
  ipcMain.handle('scene:cfg:list', (e, sceneId) => {
    try { return { ok: true, scenes: sceneCfgSvc.scenes(), items: sceneCfgSvc.list(String(sceneId || '')) }; }
    catch (err) { warnOnce('scene-cfg-list', err); return { ok: false, error: String((err && err.message) || err) }; }
  });
  ipcMain.handle('scene:cfg:read', (e, sceneId, key) => {
    try { return sceneCfgSvc.read(String(sceneId || ''), String(key || '')); }
    catch (err) { warnOnce('scene-cfg-read', err); return { ok: false, error: String((err && err.message) || err) }; }
  });
  ipcMain.handle('scene:cfg:save', (e, sceneId, key, patch) => {
    try {
      const r = sceneCfgSvc.save(String(sceneId || ''), String(key || ''), patch);
      if (!r || !r.ok) warnOnce('scene-cfg-save', new Error((r && r.error) || '保存失败'));
      return r;
    } catch (err) { warnOnce('scene-cfg-save', err); return { ok: false, error: String((err && err.message) || err) }; }
  });
  // 定时任务增删（2026-12-01）：只放行 pet 场景的 timers 这一项，
  // 别的场景/别项一律拒 —— 这是个写数组的口子，不能让它变成通用后门。
  ipcMain.handle('scene:cfg:task', (e, sceneId, key, action, payload) => {
    try {
      const sid = String(sceneId || ''), k = String(key || ''), act = String(action || '');
      if (sid !== 'pet' || k !== 'timers') return { ok: false, error: '这个口子只给 pet 的 timers 用' };
      if (act === 'add') return sceneCfgSvc.addTimer(payload || {});
      if (act === 'del') return sceneCfgSvc.removeTimer(payload && payload.index);
      return { ok: false, error: '不认识的动作：' + act };
    } catch (err) { warnOnce('scene-cfg-task', err); return { ok: false, error: String((err && err.message) || err) }; }
  });
  ipcMain.handle('scene:abil:list', (e, sceneId) => {
    try {
      const s = sceneAbilSvc.list(String(sceneId || ''));
      if (!s) return { ok: false, error: '没有这个场景：' + sceneId };
      return { ok: true, scene: s };
    } catch (err) { warnOnce('scene-abil-list', err); return { ok: false, error: String((err && err.message) || err) }; }
  });
  ipcMain.handle('scene:abil:all', () => {
    try { return { ok: true, scenes: sceneAbilSvc.all() }; }
    catch (err) { warnOnce('scene-abil-all', err); return { ok: false, error: String((err && err.message) || err) }; }
  });
  ipcMain.handle('scene:abil:find', (e, text) => {
    try {
      const r = sceneAbilSvc.find(String(text || ''));
      if (!r) return { ok: false, error: '没有场景认领这句话' };
      return { ok: true, id: r.scene.id, name: r.scene.name, session: r.scene.session, matched: r.matched };
    } catch (err) { warnOnce('scene-abil-find', err); return { ok: false, error: String((err && err.message) || err) }; }
  });
  ipcMain.handle('scene:active', async (e, sceneId) => {
    try {
      const s = sceneAbilSvc.list(String(sceneId || ''));
      if (!s) return { ok: false, error: '没有这个场景：' + sceneId };
      // 没有对话面板的工位（console：功能台 / 记忆图）不写状态：写了 sessionId='' 等于
      // 「任何会话都吃这条工位」，多项目管理那条独立会话也会被串成这个工位。
      // 保留上一个工位更安全 —— 在这个工位本来就不跟 AI 说话。
      if (!s.mainSessionId) return { ok: true, skipped: '该工位没有对话面板，保留上一个工位状态' };
      // 场景记忆目录跟着写：引擎侧只认路径，不认业务映射（映射的唯一真源是 scene-capability.js 的 MEMORY_DIR）
      // sessionId 是隔离钥匙：只有这个场景的主会话才吃这条状态，别的独立会话（多项目管理）不受影响
      const body = {
        sceneId: s.id,
        sceneDir: s.memoryDir || '',
        sessionId: s.mainSessionId || '',
        panel: s.mainPanel || '',
        pin: s.mainPin || '',
        at: Date.now(),
        card: sceneCardOf(s),
      };
      // 2026-12-01：body 是整体重写，别把 seats 冲掉 —— 冲掉就等于「用户在程序开发里切到的会话」
      // 一到别的场景再回来就没了归属，记忆回响只给最小身份段（用户实测踩到）。
      // 只继承 seats（工位会话表），其余字段一律按当前工位重算。
      await withSceneLock(async function () {
        let prev = {};
        try { prev = JSON.parse(await fsp.readFile(ACTIVE_SCENE_FILE, 'utf8')) || {}; } catch (ex) { prev = {}; }
        if (Array.isArray(prev.seats) && prev.seats.length) body.seats = prev.seats.slice(0, 20);
        await writeJsonAtomic(ACTIVE_SCENE_FILE, body);
      });
      return { ok: true, sceneId: body.sceneId, sceneDir: body.sceneDir };
    } catch (err) { warnOnce('scene-active', err); return { ok: false, error: String((err && err.message) || err) }; }
  });
  // 2026-12-01：把「用户在这个场景的面板里亲手切到的会话」登记成这个工位的会话。
  //   为什么：记忆回响原来只认「当前场景.json 的 sessionId（主会话）+ 场景 json 绑的 + 社交表」，
  //   用户在程序开发里切到别的目录的会话时，那条会话在引擎侧查不到归属 ⇒ 被当成「不属于任何场景」。
  //   写进 当前场景.json 的 seats（按 sessionId 去重、最多 20 条），记忆回响按它认工位。
  ipcMain.handle('scene:seat-session', async (e, scene, panelId, sessionId, extra) => {
    try {
      const sid = String(sessionId || '');
      const sceneId = String(scene || '');
      if (!sid || !sceneId) return { ok: false, err: '缺 sessionId / scene' };
      const s = sceneAbilSvc.list(sceneId);
      if (!s) return { ok: false, err: '没有这个场景：' + sceneId };
      const ex2 = (extra && typeof extra === 'object') ? extra : {};
      const seat = {
        sessionId: sid,
        scene: sceneId,
        sceneDir: s.memoryDir || '',
        panel: String(panelId || ''),
        pin: String(ex2.pin || ''),
        card: sceneCardOf(s),
        at: Date.now(),
      };
      await withSceneLock(async function () {
        let body = {};
        try { body = JSON.parse(await fsp.readFile(ACTIVE_SCENE_FILE, 'utf8')) || {}; } catch (ex) { body = {}; }
        const seats = (Array.isArray(body.seats) ? body.seats : [])
          .filter((x) => x && String(x.sessionId || '') !== sid);
        seats.unshift(seat);
        body.seats = seats.slice(0, 20);
        await writeJsonAtomic(ACTIVE_SCENE_FILE, body);
      });
      return { ok: true, seat: { sessionId: sid, scene: seat.sceneDir } };
    } catch (err) {
      warnOnce('scene-seat', err);
      return { ok: false, err: '登记工位会话失败：' + String((err && err.message) || err) };
    }
  });
};
