// ipc/pet.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 12）
//
// 桌宠「胡闹的大肥鱼」的设置面板 + 桌面身体控制。搬出的 15 个通道：
//   pet:settings-get / settings-set / log-tail / body-status
//   pet:appearance-get / appearance-set / body-check
//   pet:persona-status / persona-sync / body-restart / body-open-settings
//   pet:body-say / voice-get / voice-set / voice-test
//
// 参数落在 外壳\data\pet\设置.json（本机不入库），默认值在 外壳\pet\settings.default.json；
// 这里只做读写 + 展示最近派发记录，不碰引擎、不启停通道。
//
// ⚠ 5 个 let 状态（petBodyClient / petBodyTimer / petBodyStarting / petProcSvc / petSocialEcho）
//   会在身体重启时被重新赋值 ⇒ 一律经 getXxx() 现取，按值传是快照（会把「重启后已换新 client」判成没起）。
// ⚠ restarted 判断用的是 !!getBodyClient()：restartPetBodyBridge() 落定后现取，不能缓存。

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const shell = ctx.shell;
  const log = ctx.log;
  const warnOnce = ctx.warnOnce;
  const DSH_HOME = ctx.DSH_HOME;
  const petSvc = ctx.petSvc;
  const petLook = ctx.petLook;
  const petPersona = ctx.petPersona;
  const petProc = ctx.petProc;
  const restartPetBodyBridge = ctx.restartPetBodyBridge;
  const getBodyClient = ctx.getBodyClient;
  const getBodyTimer = ctx.getBodyTimer;
  const getBodyStarting = ctx.getBodyStarting;
  const getProcSvc = ctx.getProcSvc;
  const getSocialEcho = ctx.getSocialEcho;

  // ---- 桌宠设置（胡闹的大肥鱼，2026-11-13）----
  // 用户要求：桌宠不是一堆散文件，要有一个可看可改的面板。参数落在 外壳\data\pet\设置.json（本机不入库），
  //   默认值在 外壳\pet\settings.default.json；这里只做读写 + 展示最近派发记录，不碰引擎、不启停通道。
  ipcMain.handle('pet:settings-get', () => ({
    settings: petSvc.getSettings(),
    files: { 默认值: petSvc.DEFAULT_FILE, 运行值: petSvc.DATA_FILE },
    session: petSvc.petSession(),
    stats: petSvc.personaStats(),      // 人格卡现状：记了多少条、待办几件、开场注入多大
    scenes: petSvc.listScenes()      // 设置弹窗「派给谁」下拉用：真实存在的场景会话，别手写标题
  }));
  ipcMain.handle('pet:settings-set', (e, patch) => {
    const r = petSvc.setSettings(patch || {});
    // 形象开关保存后即时生效：停用就清定时器 + 收进程，换 mode/base/pet 就重连；不用重启整壳
    const touched = !!(patch && (patch.body !== undefined || patch.socialEcho !== undefined || patch.persona !== undefined));
    if (r && r.ok && touched) {
      // 性格 / 关系是 dsh-pet 的用户配置，不是它的内存参数：保存后先落盘再重启，
      // 否则「设置里改了人格，桌面上还是旧口吻」。
      if (patch.persona !== undefined || patch.body !== undefined) {
        const ps = petPersona.sync({ settings: petSvc.getSettings(), petId: (petSvc.getSettings().body || {}).pet, dshHome: DSH_HOME, logger: log });
        if (!ps.ok) log('[pet-body] 人格同步没成：' + (ps.reason || ps.error || 'unknown'));
      }
      restartPetBodyBridge().catch(function (e2) { warnOnce('pet-body-restart', e2); });
    }
    return r;
  });
  // 恢复上一版（2026-12-03）：只回滚 设置.json（人格卡 / 审批 / 免打扰 / 记忆开关一起回去），
  // 桌宠身体与人格投影按新值重同步——和保存后同一条链，别只改文件不推投影。
  ipcMain.handle('pet:settings-restore-backup', () => {
    const r = petSvc.restoreBackup();
    if (r && r.ok) {
      const ps = petPersona.sync({ settings: petSvc.getSettings(), petId: (petSvc.getSettings().body || {}).pet, dshHome: DSH_HOME, logger: log });
      if (!ps.ok) log('[pet-body] 恢复上一版后人格同步没成：' + (ps.reason || ps.error || 'unknown'));
      restartPetBodyBridge().catch(function (e2) { warnOnce('pet-body-restart', e2); });
    }
    return r;
  });
  ipcMain.handle('pet:log-tail', (e, n) => ({ file: petSvc.logPath(), rows: petSvc.tailLog(n) }));
  // 桌面身体（dsh-pet）的只读状态：设置弹窗里能看到「进程在不在 / 插件在不在 / 上一帧推了什么 / 为什么没生效」。
  ipcMain.handle('pet:body-status', () => ({
    ...(getBodyClient() ? getBodyClient().state() : { base: '', pet: '', mode: '', available: null, lastState: '', lastTask: '', lastError: '', hasToken: false }),
    timer: !!getBodyTimer(),
    starting: !!getBodyStarting(),
    settings: ((petSvc.getSettings() || {}).body) || {},
    social: getSocialEcho() ? getSocialEcho().status() : null,
    proc: getProcSvc() ? getProcSvc().status() : null,
  }));
  // 形象面板（只读总览 + 改基础外观）：所有值都从 main-config.jsonc 现读，不另存一份快照；
  // 保存后重启身体，让 dsh-pet 重新读用户配置。人格正文不在这里改（归 pet-persona.js）。
  function petAppearanceSnapshot() {
    const body = (petSvc.getSettings() || {}).body || {};
    const proc = petProc().status();
    return petLook.snapshot({
      dshHome: DSH_HOME,
      body: body,
      proc: proc,
      runtime: { pid: proc.pid, port: proc.port, token: proc.hasToken ? '1' : '' },
    });
  }
  ipcMain.handle('pet:appearance-get', () => petAppearanceSnapshot());
  ipcMain.handle('pet:appearance-set', async (e, patch) => {
    const body = (petSvc.getSettings() || {}).body || {};
    const r = petLook.save({ dshHome: DSH_HOME, petId: String(body.pet || 'main'), patch: patch || {} });
    if (r.ok && r.changed) {
      try {
        await restartPetBodyBridge();
        r.restarted = !!getBodyClient();
      } catch (e2) {
        r.restarted = false;
        r.restartError = String((e2 && e2.message) || e2);
      }
    }
    return r;
  });
  // 体检：不启动进程，只查源码 / 依赖 / 素材 / Node / Electron / 配置（设置弹窗的「体检」按钮）
  ipcMain.handle('pet:body-check', () => {
    try { return petProc().check(); } catch (e) { return { ok: false, version: '', items: [], reasons: [String((e && e.message) || e)] }; }
  });
  // 人格同步状态（只读）：设置弹窗显示「工作台人格 / 当前关系 / 上次同步」三件事，
  // 不把 dsh-pet 自己的多宠、台词、物理当工作台数据，也不反过来覆盖工作台设置。
  ipcMain.handle('pet:persona-status', () => {
    const s = petSvc.getSettings() || {};
    const p = s.persona || {};
    const built = petPersona.buildPrompt(s);
    const last = petPersona.status();
    return {
      last: last,
      petId: String((s.body || {}).pet || 'main').trim() || 'main',
      personaName: String(p.name || '胡闹的大肥鱼'),
      selfName: String(p.selfName || ''),
      proactive: String(p.proactive || ''),
      promptChars: built.text.length,
      relation: built.snapshot,
      file: last.file || petPersona.configPaths({ dshHome: DSH_HOME }).userFile,
      bodyEnabled: (s.body || {}).enabled !== false,
    };
  });
  // 手动同步：把 persona + 关系 / 情绪重写成 dsh-pet 用户配置，然后按当前方式重启身体一次。
  // 自动同步已经覆盖启动与保存性格；这个按钮用于「刚改完关系 / 情绪，想立刻让身体读新卡」。
  ipcMain.handle('pet:persona-sync', async () => {
    const s = petSvc.getSettings() || {};
    const r = petPersona.sync({ settings: s, petId: (s.body || {}).pet, dshHome: DSH_HOME, logger: log });
    let restarted = false;
    if (r.ok) {
      try { await restartPetBodyBridge(); restarted = !!getBodyClient(); } catch (e) { log('[pet-body] 人格同步后重启失败：' + String((e && e.message) || e)); }
    }
    return Object.assign({}, r, { restarted: restarted });
  });
  // 重启身体：换 mode / 端口 / 修正后不用重启整壳（先停进程再按当前设置起）
  ipcMain.handle('pet:body-restart', async () => {
    try {
      await restartPetBodyBridge();
      return {
        ok: true,
        client: getBodyClient() ? getBodyClient().state() : null,
        proc: getProcSvc() ? getProcSvc().status() : null,
      };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
  // 打开 dsh-pet 设置页：必须用带 token 的地址；裸开 /standalone-ai/ 会在「对话」里报 chat HTTP 403。
  // 只把 URL 交给 shell.openExternal，不把 token 回传给渲染层。
  ipcMain.handle('pet:body-open-settings', async () => {
    const s = petSvc.getSettings() || {};
    const b = s.body || {};
    if (b.enabled === false || String(b.kind || 'dsh-pet') !== 'dsh-pet') return { ok: false, error: '桌面身体已关闭' };
    const mode = String(b.mode || 'auto');
    if (mode === 'engine' || (mode === 'auto' && String(b.base || '').trim())) {
      return { ok: false, error: '引擎插件方式没有独立设置页，请从 dsh-pet 的插件入口打开' };
    }
    if (!petProc().status().running) return { ok: false, error: '桌面身体还没就绪，先点「重启身体」' };
    const u = petProc().settingsUrl();
    if (!u) return { ok: false, error: '桌面身体还没启动，先点「重启身体」' };
    try {
      await shell.openExternal(u);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
  // 手动说一句：只搬运文本，不生成；用于设置弹窗的「试一下」和以后审批提醒。
  ipcMain.handle('pet:body-say', (e, args) => {
    if (!getBodyClient()) return { ok: false, reason: '未启动（body.enabled=false 或引擎未就绪）' };
    return getBodyClient().say(String((args && args.text) || ''), args || {});
  });
  // 语音：dsh-pet 自带 TTS 的开关与音色。BreezeBlue 的 key 在 QQ 能力里，暂不混进这里，
  // 避免工作台语音和 QQ 语音共用一份配置、互相覆盖。
  ipcMain.handle('pet:voice-get', async () => {
    if (!getBodyClient()) return { ok: false, reason: '桌面身体未启动', voice: null };
    try { return await getBodyClient().getVoice(); } catch (e) { return { ok: false, reason: String((e && e.message) || e), voice: null }; }
  });
  ipcMain.handle('pet:voice-set', async (e, args) => {
    if (!getBodyClient()) return { ok: false, reason: '桌面身体未启动' };
    try { return await getBodyClient().setVoice(args || {}); } catch (e2) { return { ok: false, reason: String((e2 && e2.message) || e2) }; }
  });
  // 语音试听：走 dsh-pet 的 broadcast + speak，让它用自己的 TTS 念一句（不改人格、不生成内容）。
  ipcMain.handle('pet:voice-test', async (e, args) => {
    if (!getBodyClient()) return { ok: false, reason: '桌面身体未启动' };
    const text = String((args && args.text) || '我是大肥鱼，语音已经接上了。').slice(0, 100);
    try { return await getBodyClient().say(text, { duration: 12000, anim: true, speak: true }); }
    catch (e2) { return { ok: false, reason: String((e2 && e2.message) || e2) }; }
  });
};