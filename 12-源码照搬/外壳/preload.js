// 工作台 preload — 安全暴露 IPC 给渲染层
const { contextBridge, ipcRenderer, webUtils } = require('electron');
// 网页版 AI 桥：任务回调（渲染层注册，见下面 webai.onTask 的说明）
let webAiTaskCb = null;


const __wbHome = (process.env.DSH_CUSTOMER_HOME || '');
// 复盘目录：main.js 已按「env > 机器配置.json 的 reviewDir > 仓内 自我复盘」算好并写回 DSH_REVIEW_DIR，
// 这里同步读同一个值（拿不到才退回原来按 DSH_SHELL_DIR 推的默认）。
const __wbReviewDir = process.env.DSH_REVIEW_DIR
  || ((process.env.DSH_SHELL_DIR || '') ? ((process.env.DSH_SHELL_DIR || '').replace(/[\\/]外壳$/, '') + '\\自我复盘') : '');
const __wbPaths = {
  dataDir: (process.env.DSH_SHELL_DIR || '') + '\\data',
  reviewDir: __wbReviewDir,
  bootCfg: process.env.DSH_SHELL_DIR ? (process.env.DSH_SHELL_DIR + '\\data\\boot-animation.json') : '',
  memRoot: __wbHome ? (__wbHome + '\\场景记忆') : '',
  skillDir: __wbHome ? (__wbHome + '\\skills') : '',
  projectRoots: [],
};

contextBridge.exposeInMainWorld('app', {
  paths: __wbPaths,
  // ---- 原生浏览器侧栏（官方能力搬迁 ③ · 2026-09-26）----
  // 主进程实现：scripts\sidebar.js（WebContentsView 贴到主窗口 contentView，官方 platform-view.ts 同款）。
  // 渲染层面板类型还没做；先给 API，等做面板时直接调。未调用时对工作台零影响。
  browserSidebar: {
    attach: () => ipcRenderer.invoke('browser-sidebar:attach'),
    detach: () => ipcRenderer.invoke('browser-sidebar:detach'),
    setBounds: (b) => ipcRenderer.invoke('browser-sidebar:setBounds', b),
    navigate: (url) => ipcRenderer.invoke('browser-sidebar:navigate', url),
    back: () => ipcRenderer.invoke('browser-sidebar:back'),
    forward: () => ipcRenderer.invoke('browser-sidebar:forward'),
    state: () => ipcRenderer.invoke('browser-sidebar:state'),
  },
  getHarnessUrl: () => ipcRenderer.invoke('harness:url'),
  // 保命入口基础地址（2026-11-18）：场景 json 里 meta.url 写 @site:/xxx 时由 embed 渲染器用这个拼
  siteBase: () => ipcRenderer.invoke('site:base'),
  // 渲染层诊断进 server.log（2026-11-12 P0：切会话的期望/实际要留证据）
  diagLog: (m) => ipcRenderer.send('diag:log', m),
  isHarnessReady: () => ipcRenderer.invoke('harness:ready'),
  // 面板「换会话」（2026-11-12）：一次跑完 写交接 → 建新 → 改绑 → 归档旧 → 重载面板；只传已登记的 panel id
  //   结果反馈统一走顶栏 toast（window.__tbsToast），不再从主进程推面板状态字。
  harnessRotate: (panelId, opts) => ipcRenderer.invoke('harness:rotate', panelId, opts),
  // 换会话阶段进度（主进程推，2026-11-12 自动化改造）：stage = 1/3 交接 · 2/3 建会话 · 3/3 换绑
  //   返回取消订阅函数；订阅里抛错不能拖垮通道，所以逐个 try。
  onRotateProgress: (cb) => {
    const h = (_e, p) => { try { cb(p); } catch (err) { /* ignore */ } };
    ipcRenderer.on('harness:rotate-progress', h);
    return () => { try { ipcRenderer.removeListener('harness:rotate-progress', h); } catch (e) { /* ignore */ } };
  },
  // 换会话完成（含「到期自动换」）：渲染层按 panelId 只重载那一个面板，别整页刷新
  onRotated: (cb) => {
    const h = (_e, p) => { try { cb(p); } catch (err) { /* ignore */ } };
    ipcRenderer.on('harness:rotated', h);
    return () => { try { ipcRenderer.removeListener('harness:rotated', h); } catch (e) { /* ignore */ } };
  },
  // 版本信息（左上角品牌区悬停显示）：GUI / 引擎 / Electron·Chromium·Node
  getVersion: () => ipcRenderer.invoke('app:version'),
  // 性能档（2026-12-04）：主进程 perf-guard.js 判「AI 流式生成把 GPU 打满」时推过来
  //   busy=true ⇒ 渲染层挂 html[data-perf="busy"]，减负规则见 styles-perf.css
  onPerfState: (cb) => {
    const h = (_e, s) => { try { cb(s); } catch (err) { /* 可静默：订阅回调抛错不能拖垮通道 */ } };
    ipcRenderer.on('perf:state', h);
    return () => { try { ipcRenderer.removeListener('perf:state', h); } catch (e) { /* 可静默：重复退订 */ } };
  },
  getPerfState: () => ipcRenderer.invoke('perf:get'),
  // ---- 壳侧能力位（渲染层据此决定"敢不敢用"某个新策略）----
  // ★webaiGuestFreeNav：main.js 的 web-contents-created 是否已对
  //   partition="persist:webai-<key>" 的内置网页版 AI 放行"站点自身跳转/登录 SSO"。
  //   老壳没有这一位 ⇒ 渲染层不预热（否则一开 GUI，站点自己一跳就把系统浏览器弹出来）。
  //   改这里要重启 GUI 才生效，所以它天然是"新壳"的标志。
  //   ★sceneTabOrder：main.js 里 listScenarios() 会按 data\scene-tab-order.json 排好序返回，
  //   并且有 'scenes:order:set' 通道可以回报拖拽结果。老壳没有这一位 ⇒ 渲染层退回去用 localStorage，
  //   绝不"报了顺序却没人接"（那会表现为拖完重启就复位）。
  //   改这里要重启 GUI 才生效，所以它天然是"新壳"的标志。
  //   ★warmGateOff：外站预热闸门的对照开关（TBS_WARM_GATE_OFF=1 ⇒ 维持"启动即预热"的旧行为）。
  //   2026-11-14 加：默认让预热等引擎就绪（详见 renderers.js 的 warmAfterEngineReady 注释）。
  caps: { webaiGuestFreeNav: true, sceneTabOrder: true, warmGateOff: process.env.TBS_WARM_GATE_OFF === '1' },
  // 场景标签拖拽换位：把新顺序交给主进程（唯一权威，见 main.js 的 SCENE_ORDER_FILE）
  setSceneOrder: (ids) => ipcRenderer.invoke('scenes:order:set', ids),
  // 主进程有没有存过顺序（渲染层据此决定要不要把老版本的 localStorage 顺序迁移过去）
  getSceneOrder: () => ipcRenderer.invoke('scenes:order:get'),
  // 只用于「截图 + 日志」排查；布局 CSS / 修复 JS 的唯一真源在渲染层（2026-12-01 收敛，别再往主进程塞第二份）
  injectHarnessPanel: (webContentsId, note) => ipcRenderer.invoke('harness:wv:inject', webContentsId, note || ''),
  listScenarios: () => ipcRenderer.invoke('scenarios:list'),
  getScenario: (id) => ipcRenderer.invoke('scenario:get', id),
  // ---- 程序开发 · 项目下拉（2026-11-11）----
  // 缺这组 = 主进程/preload 还是旧的 ⇒ 面板会显示「需重启工作台」，不会假装能用。
  sceneProjects: (scene, panelId) => ipcRenderer.invoke('scene:projects', scene, panelId),
  sceneSwitchProject: (scene, panelId, root) => ipcRenderer.invoke('scene:switch-project', scene, panelId, root),
  // 伞目录项目（grape）在 Git 面板里选子仓（2026-12-03）：记住这个项目用的仓，切项目自动跟
  sceneProjectGitRepo: (scene, panelId, repo) => ipcRenderer.invoke('scene:project-git-repo', scene, panelId, repo),
  sceneAddProject: (scene, panelId) => ipcRenderer.invoke('scene:add-project', scene, panelId),
  // 项目登记 CRUD（2026-11-30）：改名 / 别名 / 路径 / 归属 + 取消登记（只删登记，不动磁盘与记忆）
  sceneProjectSave: (req) => ipcRenderer.invoke('scene:project-save', req),
  sceneProjectUnregister: (req) => ipcRenderer.invoke('scene:project-unregister', req),
  // ---- 场景内多会话（2026-11-13）：面板标题栏的「会话」条用它 ----
  // 缺这两个 = 主进程/preload 还是旧的 ⇒ 面板里不挂会话条（不会半残：按钮直接不出现）。
  sceneSessions: (scene, panelId) => ipcRenderer.invoke('scene:sessions', scene, panelId),
  sceneNewSession: (scene, panelId, purpose, opt) => ipcRenderer.invoke('scene:new-session', scene, panelId, purpose, opt || {}),
  // 2026-12-01：在这个场景的面板里切到别的会话时，把它登记成这个工位的会话（记忆回响据此认工位）
  sceneSeatSession: (scene, panelId, sessionId, extra) => ipcRenderer.invoke('scene:seat-session', scene, panelId, sessionId, extra || {}),
  // ---- 一个 agent 一条主会话（2026-11-30）：人格场景左侧「对话」列表 ----
  // 缺这些 = 主进程/preload 还是旧的 ⇒ 列表显示「需重启工作台」，不假装能用。
  newMainSession: () => ipcRenderer.invoke('session:new-main'),
  switchMainSession: (id) => ipcRenderer.invoke('session:switch-main', id),
  archiveMainSession: (id) => ipcRenderer.invoke('session:archive-main', id),
  mainSessionInfo: () => ipcRenderer.invoke('session:main-info'),
  // 对话导出 / 永久删除（2026-11-30，CRUD 清单 P2）：导出走引擎自带路由，删除先自动备份一份 md
  exportMainSession: (id, opt) => ipcRenderer.invoke('session:export', id, opt || {}),
  removePreviewMainSession: (id) => ipcRenderer.invoke('session:remove-preview', id),
  removeMainSession: (id, opt) => ipcRenderer.invoke('session:remove', id, opt || {}),
  sessionStorageStats: () => ipcRenderer.invoke('session:storage'),
  openSessionExportDir: (dir) => ipcRenderer.invoke('session:open-export-dir', dir),
  // 一个 agent 多工位：告诉主进程「现在在哪个工位」。引擎侧场景记忆按它注入场景卡与该工位的 §〇，
  // 会话还是同一条 —— 换工位只换工作面，不换人。
  setActiveScene: (id) => ipcRenderer.invoke('scene:active', id),
  // ---- 社交场景 · 消息流（2026-11-13）----
  // 缺这个命名空间 = 主进程/preload 还是旧的 ⇒ so-msg 面板显示「重启一次工作台」，不会假装有数据。
  social: {
    flow: (args) => ipcRenderer.invoke('social:flow', args),
    viewGet: () => ipcRenderer.invoke('social:view-get'),
    viewSet: (patch) => ipcRenderer.invoke('social:view-set', patch),
    // 通用回复策略：微信 / QQ / 飞书共用；读不到就返回 null，渲染层显示「重启一次工作台」。
    replyPolicyGet: () => ipcRenderer.invoke('social:reply-policy-get'),
    replyPolicySave: (patch) => ipcRenderer.invoke('social:reply-policy-save', patch || {}),
    // 关系与情绪：人可见；关系标准 / 情绪规则由代码固定，面板只读（用户 2026-11 明确）。
    // 写接口（relation-config-save / mood-set / mood-reset）只留主进程给工具，不暴露渲染层。
    relationGet: () => ipcRenderer.invoke('social:relation-get'),
    relationSavePerson: (patch) => ipcRenderer.invoke('social:relation-save-person', patch || {}),
    relationResetPerson: (patch) => ipcRenderer.invoke('social:relation-reset-person', patch || {}),
    relationSeed: (args) => ipcRenderer.invoke('social:relation-seed', args || {}),
    relationPatrol: () => ipcRenderer.invoke('social:relation-patrol'),
    relationPreview: (args) => ipcRenderer.invoke('social:relation-preview', args || {})
  },
  // ---- 程序开发 · 需求记录（2026-11-30）----
  // 独立 SQLite 台账（外壳\data\需求库.db），不接工作台记忆；缺这个命名空间 = preload/主进程还是旧的。
  req: {
    meta: () => ipcRenderer.invoke('req:meta'),
    list: (args) => ipcRenderer.invoke('req:list', args || {}),
    get: (id) => ipcRenderer.invoke('req:get', Number(id) || 0),
    parseSql: (sql) => ipcRenderer.invoke('req:parse-sql', String(sql || '')),
    create: (payload) => ipcRenderer.invoke('req:create', payload || {}),
    save: (payload) => ipcRenderer.invoke('req:save', payload || {}),
    remove: (id) => ipcRenderer.invoke('req:delete', Number(id) || 0),
    stats: () => ipcRenderer.invoke('req:stats'),
    analytics: (args) => ipcRenderer.invoke('req:analytics', args || {}),
    draftSave: (p) => ipcRenderer.invoke('req:draft-save', p || {}),
    draftFlush: (p) => ipcRenderer.send('req:draft-flush', p || {}),
    draftGet: (key) => ipcRenderer.invoke('req:draft-get', String(key || '')),
    draftState: () => ipcRenderer.invoke('req:draft-state'),
    draftClear: (key) => ipcRenderer.invoke('req:draft-clear', String(key || '')),
    draftList: () => ipcRenderer.invoke('req:draft-list'),
    draftPurge: (args) => ipcRenderer.invoke('req:draft-purge', args || {}),
    draftPurgeOrphans: (keepFolders) => ipcRenderer.invoke('req:draft-purge-orphans', Array.isArray(keepFolders) ? keepFolders : []),
    // UI 参考图（可选）：选图 / 拖进来 / 粘贴截图；按需求编号复制进 外壳\data\需求附件\<编号> 后返回带缩略图的条目
    pickImages: (folder) => ipcRenderer.invoke('req:pick-images', String(folder || '')),
    attachImages: (paths, folder) => ipcRenderer.invoke('req:attach-images', Array.isArray(paths) ? paths : [], String(folder || '')),
    pasteImage: (folder) => ipcRenderer.invoke('req:paste-image', String(folder || '')),
    copy: (text) => ipcRenderer.invoke('clipboard:write', String(text || ''))
  },
  // ---- QQ 私聊 / 群聊独立会话（2026-11-19）----
  // 缺这个命名空间 = preload/主进程还是旧的 ⇒ QQ 卡片显示「重启一次工作台」，不假装能配。
  qqChats: {
    status: () => ipcRenderer.invoke('qq-chat:status'),
    ensure: () => ipcRenderer.invoke('qq-chat:ensure'),
    add: (args) => ipcRenderer.invoke('qq-chat:add', args || {}),
    remove: (args) => ipcRenderer.invoke('qq-chat:remove', args || {}),
    contacts: () => ipcRenderer.invoke('qq-chat:contacts')
  },
  // ---- QQ 群聊旁听 / 随机接话（2026-11-19）----
  qqGroups: {
    status: () => ipcRenderer.invoke('qq-group:status'),
    settingsGet: () => ipcRenderer.invoke('qq-group:settings-get'),
    settingsSave: (patch) => ipcRenderer.invoke('qq-group:settings-save', patch || {}),
    refresh: () => ipcRenderer.invoke('qq-group:refresh')
  },
  // ---- QQ 媒体能力（2026-11-19）----
  // 语音转写 / 语音合成。缺这个命名空间 = preload 还是旧的，QQ 卡片明确显示重启提示。
  qqMedia: {
    status: () => ipcRenderer.invoke('qq-media:status'),
    settingsSave: (patch) => ipcRenderer.invoke('qq-media:settings-save', patch || {}),
    ttsTest: (args) => ipcRenderer.invoke('qq-media:tts-test', args || {})
  },
  // ---- 聊天长期档案（2026-11-19）----
  // 缺这个命名空间 = preload/主进程还是旧的 ⇒ 社交标题行的「聊天档案」按钮显示重启提示，不假装有数据。
  chatArchive: {
    status: () => ipcRenderer.invoke('archive:status'),
    settingsGet: () => ipcRenderer.invoke('archive:settings-get'),
    settingsSave: (patch) => ipcRenderer.invoke('archive:settings-save', patch || {}),
    sync: () => ipcRenderer.invoke('archive:sync'),
    chats: () => ipcRenderer.invoke('archive:chats'),
    recent: (args) => ipcRenderer.invoke('archive:recent', args || {}),
    search: (args) => ipcRenderer.invoke('archive:search', args || {}),
    quote: (args) => ipcRenderer.invoke('archive:quote', args || {}),
    daily: (args) => ipcRenderer.invoke('archive:daily', args || {}),
    replyStatus: (args) => ipcRenderer.invoke('archive:reply-status', args || {}),
    memories: (args) => ipcRenderer.invoke('archive:memories', args || {}),
    memoryAdd: (args) => ipcRenderer.invoke('archive:memory-add', args || {}),
    // 管理面（2026-11-30）：导出到 <dsh>\社交档案\导出，删除先备份再记墓碑，保留策略按天数
    exportData: (args) => ipcRenderer.invoke('archive:export', args || {}),
    rangePreview: (args) => ipcRenderer.invoke('archive:range-preview', args || {}),
    remove: (args) => ipcRenderer.invoke('archive:delete', args || {}),
    retentionPreview: (args) => ipcRenderer.invoke('archive:retention-preview', args || {}),
    retentionApply: (args) => ipcRenderer.invoke('archive:retention-apply', args || {}),
    deletedRanges: (args) => ipcRenderer.invoke('archive:deleted-ranges', args || {})
  },
  // ---- QQ 个人号桥接（SnowLuma，2026-11-13）----
  // 随壳启动/退出；面板上的齿轮按钮用它确认"起没起"，没起就先拉起再开窗口。
  bridge: {
    snowlumaStatus: () => ipcRenderer.invoke('bridge:snowluma-status'),
    snowlumaStart: () => ipcRenderer.invoke('bridge:snowluma-start'),
    snowlumaStop: () => ipcRenderer.invoke('bridge:snowluma-stop'),
    // 双开只接指定的 QQ 号：读当前策略 / 写 autoLoadMode + autoLoadUin
    qqAutoLoadStatus: () => ipcRenderer.invoke('bridge:qq-autoload-status'),
    qqAutoLoadSet: (patch) => ipcRenderer.invoke('bridge:qq-autoload-set', patch || {}),
    // 换号后同步插件 selfUin（写前备份、写完复核；不再让用户手改 qq-bridge.config.json）
    qqSelfUinSync: (uin) => ipcRenderer.invoke('bridge:qq-self-uin-sync', uin),
    setWebuiPassword: (pwd) => ipcRenderer.invoke('bridge:set-webui-password', pwd)
  },
  // ---- 微信个人号通道（whale_girl，2026-11-18）----
  // 缺这个命名空间 = preload/主进程还是旧的 ⇒ 微信卡片显示「重启一次工作台」，不自作聪明。
  wechat: {
    status: () => ipcRenderer.invoke('wechat:status'),
    start: () => ipcRenderer.invoke('wechat:start'),
    stop: () => ipcRenderer.invoke('wechat:stop'),
    selfCheck: () => ipcRenderer.invoke('wechat:selfcheck'),
    sendTest: (args) => ipcRenderer.invoke('wechat:send-test', args),
    pinAccount: (account) => ipcRenderer.invoke('wechat:pin-account', { account: account || '' }),
    settingsGet: () => ipcRenderer.invoke('wechat:settings-get'),
    settingsSave: (args) => ipcRenderer.invoke('wechat:settings-save', args || {}),
    syncBreeze: () => ipcRenderer.invoke('wechat:sync-breeze'),
    visionTest: () => ipcRenderer.invoke('wechat:vision-test'),
    stickerStatus: () => ipcRenderer.invoke('wechat:sticker-status'),
    stickerGenerate: (args) => ipcRenderer.invoke('wechat:sticker-generate', args || {}),
    stickerSend: (args) => ipcRenderer.invoke('wechat:sticker-send', args || {}),
  // 试发（2026-12-02）：不指定通道，QQ → 微信挑第一条通的，返回 channel / tried
  stickerSendAny: (args) => ipcRenderer.invoke('sticker:send-any', args || {}),
    momentsRead: (args) => ipcRenderer.invoke('wechat:moments-read', args || {}),
    momentsAction: (args) => ipcRenderer.invoke('wechat:moments-action', args || {}),
    momentsResult: (id) => ipcRenderer.invoke('wechat:moments-result', { id: id || '' }),
    momentsSnapshot: () => ipcRenderer.invoke('wechat:moments-snapshot'),
    diaryGenerate: () => ipcRenderer.invoke('wechat:diary-generate'),
    diaryRead: () => ipcRenderer.invoke('wechat:diary-read'),
    remindersList: () => ipcRenderer.invoke('wechat:reminders-list'),
    reminderCancel: (id) => ipcRenderer.invoke('wechat:reminder-cancel', { id: id || '' }),
    copyText: (text) => ipcRenderer.invoke('clipboard:write', String(text || '')),
    openPath: (p) => ipcRenderer.invoke('shell:open-path', String(p || ''))
  },
  // ---- 外发安全闸门（2026-11-18）----
  // 缺这个命名空间 = preload/主进程还是旧的 ⇒ 通道面板的「安全闸门」按钮会提示重启，不会假装能配。
  outbound: {
    get: () => ipcRenderer.invoke('outbound:get'),
    set: (patch) => ipcRenderer.invoke('outbound:set', patch || {}),
    status: () => ipcRenderer.invoke('outbound:status'),
    audit: (n) => ipcRenderer.invoke('outbound:audit', n),
    assetsRefresh: () => ipcRenderer.invoke('outbound:assets-refresh'),
    qqApply: () => ipcRenderer.invoke('outbound:qq-apply'),
    qqRestore: () => ipcRenderer.invoke('outbound:qq-restore'),
    selfCheck: () => ipcRenderer.invoke('outbound:selfcheck'),
    test: (text, channel) => ipcRenderer.invoke('outbound:test', { text: text, channel: channel }),
    openDir: () => ipcRenderer.invoke('outbound:open-dir')
  },
  // ---- 桌宠设置（胡闹的大肥鱼，2026-11-13）----
  // 缺这个命名空间 = preload 还是旧的 ⇒ petset 面板显示「重启一次工作台」，不假装能存。
  pet: {
    settingsGet: () => ipcRenderer.invoke('pet:settings-get'),
    settingsSet: (patch) => ipcRenderer.invoke('pet:settings-set', patch),
    settingsRestoreBackup: () => ipcRenderer.invoke('pet:settings-restore-backup'),
    logTail: (n) => ipcRenderer.invoke('pet:log-tail', n),
    bodyStatus: () => ipcRenderer.invoke('pet:body-status'),
    bodyCheck: () => ipcRenderer.invoke('pet:body-check'),
    bodyRestart: () => ipcRenderer.invoke('pet:body-restart'),
    bodyOpenSettings: () => ipcRenderer.invoke('pet:body-open-settings'),
    appearanceGet: () => ipcRenderer.invoke('pet:appearance-get'),
    appearanceSet: (patch) => ipcRenderer.invoke('pet:appearance-set', patch || {}),
    bodyPersonaStatus: () => ipcRenderer.invoke('pet:persona-status'),
    bodyPersonaSync: () => ipcRenderer.invoke('pet:persona-sync'),
    bodySay: (args) => ipcRenderer.invoke('pet:body-say', args || {}),
    voiceGet: () => ipcRenderer.invoke('pet:voice-get'),
    voiceSet: (args) => ipcRenderer.invoke('pet:voice-set', args || {}),
    voiceTest: (args) => ipcRenderer.invoke('pet:voice-test', args || {})
  },
  // ---- 设置：读取 / 打开 Harness 配置文件 ----
  settings: {
    list: () => ipcRenderer.invoke('settings:list'),
    open: (which) => ipcRenderer.invoke('settings:open', which)
  },
  // ---- 余额实时显示（DeepSeek 平台，密钥只在主进程）----
  balance: {
    get: () => ipcRenderer.invoke('balance:get'),
    refresh: () => ipcRenderer.invoke('balance:refresh'),
    open: () => ipcRenderer.invoke('balance:open'),
    onUpdate: (cb) => { ipcRenderer.on('balance:update', (e, v) => cb(v)); }
  },
  // ---- 千问余额（复用内嵌控制台登录态，不依赖本机 CLI）----
  qwenBalance: {
    get: (force) => ipcRenderer.invoke('qwen:balance', force === true)
  },
  // ---- 手机远程访问（dsh-plugin-remote-access 插件）----
  remoteAccess: {
    status: () => ipcRenderer.invoke('remoteAccess:status'),
    qr: () => ipcRenderer.invoke('remoteAccess:qr'),
    guideImage: () => ipcRenderer.invoke('remoteAccess:guideImage'),
    action: (a) => ipcRenderer.invoke('remoteAccess:action', a)
  },
  // ---- 外观：同步窗口底色（浅色主题避免闪黑）----
  theme: {
    setWindowBg: (color) => ipcRenderer.invoke('theme:set-window-bg', color)
  },
  // ---- 宿主通用能力（不属于任何场景，任何场景都可调用）----
  app: {
    openPath: (target) => ipcRenderer.invoke('app:open-path', target),
    revealPath: (target) => ipcRenderer.invoke('app:reveal-path', target),
    // 删除一个文件/文件夹：主进程走 shell.trashItem（进回收站，可从回收站恢复），失败就报错，绝不永久删。
    // 缺这个 = 主进程还是旧的（2026-12-01 之前启动的），面板会提示「重启一次工作台」。
    trashPath: (target) => ipcRenderer.invoke('app:trash-path', target)
  },
  // ---- 宿主通用能力：读写文本文件（预览面板 / 流程画布节点用）----
  // 缺这个命名空间 = 主进程还是旧的（2026-09-20 之前启动的），要重启一次 GUI 才有。
  file: {
    read: (p) => ipcRenderer.invoke('kun:file:read', p),
    write: (p, text) => ipcRenderer.invoke('kun:file:write', p, text),
    stat: (p) => ipcRenderer.invoke('kun:file:stat', p),
    // 项目内容全局搜索（2026-11-24）：root = 当前项目根，query = 关键字；只读，返回文件 + 行号。
    // 缺这个 = 主进程/预加载还是旧的 ⇒ 搜索抽屉会提示「重启一次工作台」。
    search: (root, query, opts) => ipcRenderer.invoke('kun:file:search', root, query, opts),
    // Office/WPS 文档 → PDF（2026-10-13 加）：主进程借本机 Office 的 COM 转一次，缓存到 %TEMP%，
    // 渲染层拿回来的 pdf 路径喂给内核 PDF 阅读器 ⇒ Word / Excel / PPT 也能在预览面板里看。
    // 缺这个 = 主进程还是旧的 ⇒ 要重启一次 GUI（预览层会退回"用系统默认程序打开"的卡片，不会白屏）。
    toPdf: (p) => ipcRenderer.invoke('kun:file:toPdf', p)
  },
  // ---- 记忆注入台账（2026-11-25）：场景「记忆」右侧抽屉「注入台账」用 ----
  // 只读；参数只有 { preview?: { scene, panel, query } }，不传就是台账（每个面板注入没注入）。
  // 缺这个命名空间 = 主进程还是旧的 ⇒ 抽屉会提示「重启一次工作台」。
  memInject: {
    get: (opt) => ipcRenderer.invoke('mem-inject:get', opt || {})
  },
  // ---- 记忆代谢（2026-11-27）：记忆场景「记忆代谢」抽屉用；读报告 / 改参数 / 记一次想起 ----
  // 缺这个命名空间 = 主进程/预加载还是旧的 ⇒ 抽屉提示「重启一次工作台」。
  memDecay: {
    get: (opt) => ipcRenderer.invoke('mem-decay:get', opt || {}),
    set: (patch) => ipcRenderer.invoke('mem-decay:set', patch || {}),
    review: (opt) => ipcRenderer.invoke('mem-decay:review', opt || {})
  },
  // ---- 记忆待复核（2026-11-26）：记忆场景「待复核」抽屉用；列 / 确认（keep|restore）/ 打开 ----
  // 缺这个命名空间 = 主进程还是旧的 ⇒ 抽屉提示「重启一次工作台」。
  memReview: {
    list: () => ipcRenderer.invoke('mem-review:list'),
    act: (o) => ipcRenderer.invoke('mem-review:act', o || {}),
    open: (o) => ipcRenderer.invoke('mem-review:open', o || {})
  },
  // ---- 记忆条目（2026-11-30）：纠错 / 软删 / 回收站，场景「记忆」的「记忆条目」抽屉用 ----
  // 缺这个命名空间 = 主进程/预加载还是旧的 ⇒ 抽屉提示「重启一次工作台」。
  memEntries: {
    scenes: () => ipcRenderer.invoke('mem-entries:scenes'),
    list: (o) => ipcRenderer.invoke('mem-entries:list', o || {}),
    read: (o) => ipcRenderer.invoke('mem-entries:read', o || {}),
    save: (o) => ipcRenderer.invoke('mem-entries:save', o || {}),
    remove: (o) => ipcRenderer.invoke('mem-entries:remove', o || {}),
    trash: (o) => ipcRenderer.invoke('mem-entries:trash', o || {}),
    restore: (o) => ipcRenderer.invoke('mem-entries:restore', o || {}),
    purge: (o) => ipcRenderer.invoke('mem-entries:purge', o || {})
  },
  // ---- 技能进化（2026-11-26）：记忆场景「技能进化台」抽屉用 ----
  // 一个 call(action, opt) 走完所有动作（动作白名单在主进程，渲染层不能传任意命令）。
  // 缺这个命名空间 = 主进程/预加载还是旧的 ⇒ 抽屉提示「重启一次工作台」。
  skills: {
    call: (action, opt) => ipcRenderer.invoke('skills:call', action, opt || {})
  },
    // ---- 本机系统信息（2026-10-06 新增；本地电脑场景（原名电脑清理）用）：磁盘分区容量 ----
    // 缺这个命名空间 = 主进程还是旧的 ⇒ 要重启一次 GUI 才有（面板会先显示提示，不会白屏）。
    sys: {
      disks: () => ipcRenderer.invoke('kun:sys:disks'),
      load: () => ipcRenderer.invoke('kun:sys:load')
    },
    // ---- git 面板（程序开发场景）：分支 / 工作区变更 / 提交历史 / 提交 / 推拉 ----
    // 读：panel / diff / show / log；写：commit / switch / checkout / fetch / push / pull。
    // 缺这个命名空间 = 主进程/预加载还是旧的 ⇒ 面板显示「重启一次工作台」，不会白屏。
    git: {
      panel: (repo) => ipcRenderer.invoke('kun:git:panel', repo),
      // 单文件 diff：不带 hash = 工作区（已暂存 + 未暂存）；带 hash = 那次提交里这个文件的改动（历史详情双击用）。
      //   ⛔ 第三个参数必须原样透传：主进程靠它分辨「提交 vs 父提交」和「工作区 vs HEAD」，
      //   漏传会让历史页所有文件都掉进工作区分支（干净文件报「没有可显示的差异」，脏文件更糟——显示成工作区改动）。
      diff: (repo, file, hash) => ipcRenderer.invoke('kun:git:diff', repo, file, hash),
      // 两栏 diff（历史详情 / 与工作区比较）：主进程只回补丁与两侧版本号，预览面板排版
      diff2: (repo, file, opts) => ipcRenderer.invoke('kun:git:diff2', repo, file, opts),
      show: (repo, hash) => ipcRenderer.invoke('kun:git:show', repo, hash),
      checkout: (repo, rev, opts) => ipcRenderer.invoke('kun:git:checkout', repo, rev, opts),
      commit: (repo, files, message, opts) => ipcRenderer.invoke('kun:git:commit', repo, files, message, opts),
      log: (repo, rev) => ipcRenderer.invoke('kun:git:log', repo, rev),
      // 面板本机配置（2026-11-17）：变更单 = IDEA 那种「自定义命名的文件分组」+ 不参与提交的路径规则；
      //   落 外壳\data\git-变更单.json，按仓库绝对路径分桶。缺这两个 API = 旧预加载 ⇒ 面板能开、配置只存内存。
      listsGet: () => ipcRenderer.invoke('kun:git:lists-get'),
      listsSet: (repo, one) => ipcRenderer.invoke('kun:git:lists-set', repo, one),
      // 切分支 / 拉远程：写操作（只动工作区）。切分支工作区脏时主进程默认拒绝，传 {force:true} 才继续。
      switch: (repo, name, opts) => ipcRenderer.invoke('kun:git:switch', repo, name, opts),
      // fetch 只取当前分支跟踪的远端；pull 自己先判冲突（无冲突直接合，有冲突回文件清单）
      fetch: (repo) => ipcRenderer.invoke('kun:git:fetch', repo),
      // 右键菜单 / 工具栏的 Push / Update：push 有 upstream 就直推、没有就建跟踪
      push: (repo) => ipcRenderer.invoke('kun:git:push', repo),
      pull: (repo, opts) => ipcRenderer.invoke('kun:git:pull', repo, opts),
      // 冲突处理（2026-11-18，2026-12-01 改成 IDEA 那套：选文件 → 合并编辑器手动解决 → 完成合并）：
      //   detail/resolve 是合并编辑器的读写；take/mark 是列表里的整份取一侧 / 标记；continue/abort 收尾。
      conflictDetail: (repo, file) => ipcRenderer.invoke('kun:git:conflict:detail', repo, file),
      conflictResolve: (repo, file, text) => ipcRenderer.invoke('kun:git:conflict:resolve', repo, file, text),
      conflictTake: (repo, file, side) => ipcRenderer.invoke('kun:git:conflict:take', repo, file, side),
      conflictMark: (repo, file) => ipcRenderer.invoke('kun:git:conflict:mark', repo, file),
      conflictContinue: (repo) => ipcRenderer.invoke('kun:git:conflict:continue', repo),
      conflictAbort: (repo) => ipcRenderer.invoke('kun:git:conflict:abort', repo)
    },
    // ---- 本地抠图（2026-10-20 宿主：「智能抠图做成本地工具」）----
    // 引擎 = <工作台>\工具\抠图\venv 里的 rembg（离线，图片不出本机）；status 看引擎/模型在不在。
    // 缺这个命名空间 = 主进程还是旧的 ⇒ 要重启一次工作台才有。
    // ---- 本地模型开关（2026-10-20 dg-dsh 派单）----
    // 状态/切换都转发给 <工作台>\工具\本地模型.mjs（离线 llama.cpp + Qwen3-8B，127.0.0.1:8080）。
    // 缺这个命名空间 = 主进程还是旧的 ⇒ 重启一次工作台。
  // ---- 拖文件进画布 / 选生成路径 / 选具体文件 / 窗口置顶（2026-09-23 第七轮 + 第十一轮）----
  // filePath：拖进画布的文件 → 真实路径（webUtils.getPathForFile 是 Electron 新 API；
  //   老壳没有它 ⇒ 渲染层退回 File.path，照样能用）。pickFolder：选文件夹（待生成的存到哪；
  //   2026-11-24 可传 {title, buttonLabel}，全局搜索「选目录」复用同一个系统框）；
  //   pickFile：选具体文件（参考素材的路径）；setAlwaysOnTop：独立窗口置顶开关。
  filePath: (file) => { try { return webUtils.getPathForFile(file); } catch (e) { return ''; } },
  pickFolder: (opts) => ipcRenderer.invoke('kun:pick-folder', opts || {}),
  pickFile: (opts) => ipcRenderer.invoke('kun:pick-file', opts || {}),
  setAlwaysOnTop: (on) => ipcRenderer.invoke('kun:set-always-on-top', !!on),
  // ---- 宿主通用能力：探测本机端口在不在（流程画布「ComfyUI 控制台 / 工作台」节点的状态点）----
  // 同样：缺这个命名空间 = 主进程还是旧的，要重启一次 GUI 才有（面板里会降级成"要重启一次 GUI"）。
  net: {
    probe: (host, port, timeoutMs) => ipcRenderer.invoke('kun:net:probe', host, port, timeoutMs)
  },
  // ---- 技能（Skill）：清单 / 打开技能目录或正文 ----
  skills: {
    list: () => ipcRenderer.invoke('skills:list'),
    open: (target) => ipcRenderer.invoke('skills:open', target)
  },
  // ---- 总入口 · 派发巡检（超时 / 干完未回执 / 待批准；补投与批准要人点按钮）----
  dispatch: {
    dog: () => ipcRenderer.invoke('dispatch:dog'),
    dogFix: (id) => ipcRenderer.invoke('dispatch:dogFix', id),
    dogOpen: (id) => ipcRenderer.invoke('dispatch:dogOpen', id),
    // 工单表（2026-12-03 · P0 影子层）：只读列表 + 打开原始 JSON，写操作 P1 才开
    tickets: () => ipcRenderer.invoke('dispatch:tickets'),
    ticketOpen: (id) => ipcRenderer.invoke('dispatch:ticketOpen', id),
    // 壳内派给项目：壳外脚本拿不到 DSH_TOKEN，所以这里由主进程起 dispatch.mjs（env 自带 token）
    send: (payload) => ipcRenderer.invoke('dispatch:send', payload || {}),
    // 待批准队列（confirm 级不再靠聊天点头）：列出 / 批准 / 忽略
    approvals: () => ipcRenderer.invoke('dispatch:approvals'),
    approve: (id) => ipcRenderer.invoke('dispatch:approve', id),
    drop: (id) => ipcRenderer.invoke('dispatch:drop', id),
    // 定时触发（Trigger）：到点自动派；confirm 级照样进待批准
    timers: () => ipcRenderer.invoke('dispatch:timers'),
    timerToggle: (id, on) => ipcRenderer.invoke('dispatch:timerToggle', id, on),
    // 定时任务增改删 / 立即执行 / 历史（2026-11-30）
    timerSave: (req) => ipcRenderer.invoke('dispatch:timerSave', req || {}),
    timerRemove: (id) => ipcRenderer.invoke('dispatch:timerRemove', id),
    timerRun: (id) => ipcRenderer.invoke('dispatch:timerRun', id),
    timerHistory: (limit) => ipcRenderer.invoke('dispatch:timerHistory', limit)
  },
  // 2026-10-28 客户「<客户>」：把工业软件窗口内置成面板（owner-overlay）
  // appwin（外部工业软件内嵌）公开版不随包发布：代理脚本不在仓里，入口已撤下（2026-12-03）。
  onHarnessReady: (cb) => {
    ipcRenderer.on('harness:ready', () => cb());
  },
  // ---- 启动加载页：进度订阅 / 快照 / 失败重试 ----
  onBootProgress: (cb) => { ipcRenderer.on('boot:progress', (e, v) => cb(v)); },
  bootState: () => ipcRenderer.invoke('boot:state'),
  bootRetry: () => ipcRenderer.invoke('boot:retry'),
  // ---- 首启下载引擎（安装包不带引擎）----
  engineStatus: () => ipcRenderer.invoke('engine:status'),
  engineDownload: () => ipcRenderer.invoke('engine:download'),
  enginePickLocal: () => ipcRenderer.invoke('engine:pick-local'),
  // ---- 外链与探测（程序开发场景的「网址」面板 code-urls 在用；个人站面板已于 2026-11-12 删除）----
  site: {
    open: (url) => ipcRenderer.invoke('site:open', url),
    probe: (url) => ipcRenderer.invoke('site:probe', url)
  },
  // ---- 程序开发场景：把项目 H5 用手机尺寸窗口打开（400×830，独立持久会话记住登录）----
  code: {
    phoneWindow: (url, title) => ipcRenderer.invoke('code:phone-window', url, title)
  },
  // ---- 生活场景：内容源/发布配置与小号账号（2026-11-25）----
  lifeConfig: {
    get: () => ipcRenderer.invoke('life:config:get'),
    save: (payload) => ipcRenderer.invoke('life:config:save', payload),
    syncAccount: () => ipcRenderer.invoke('life:account:sync'),
    // 当前视频（2026-12-03）：B 站面板同步「主人正在看哪条」→ 场景记忆\生活\当前视频.json
    // 缺这个 = preload / 主进程还是旧的 ⇒ 同步静默失效，面板照常能看，只是 AI 不知道看的哪条
    setCurrentVideo: (payload) => ipcRenderer.invoke('life:current-video:set', payload)
  },
  // ---- B站评论 @ 入站（2026-12-04）：状态 / 立即检查 ----
  bili: {
    inboxStatus: () => ipcRenderer.invoke('bili:inbox-status'),
    pollNow: () => ipcRenderer.invoke('bili:poll-now')
  },
  // ---- 社交场景：主动出消息走哪个通道（默认 微信 → QQ → 飞书 → 其它，2026-11-25）----
  channelPriority: {
    get: () => ipcRenderer.invoke('channel:priority:get'),
    save: (payload) => ipcRenderer.invoke('channel:priority:save', payload),
    probe: () => ipcRenderer.invoke('channel:probe')
  },
  // ---- 场景设置目录（每个场景一张「设置」卡，2026-11-25）----
  // 列项 / 读一项 / 只写白名单字段；表在 外壳\scene-config.js
  sceneCfg: {
    list: (sceneId) => ipcRenderer.invoke('scene:cfg:list', sceneId),
    read: (sceneId, key) => ipcRenderer.invoke('scene:cfg:read', sceneId, key),
    save: (sceneId, key, patch) => ipcRenderer.invoke('scene:cfg:save', sceneId, key, patch),
    // 定时任务增删（2026-12-01）：action = 'add' | 'del'；只对 pet / timers 放行
    task: (sceneId, key, action, payload) => ipcRenderer.invoke('scene:cfg:task', sceneId, key, action, payload)
  },
  // 场景能力目录（2026-11-25）：面板「能力」弹窗读这一份，与 工具\scene-capability.mjs 同一算法
  sceneAbil: {
    list: (sceneId) => ipcRenderer.invoke('scene:abil:list', sceneId),
    all: () => ipcRenderer.invoke('scene:abil:all'),
    find: (text) => ipcRenderer.invoke('scene:abil:find', text)
  },
  // ---- 自我复盘场景：本地文档树（根＝<工作台>\自我复盘，路径由主进程夹在本目录内）----
  // 读：root / files / read；写：create / write / rename / delete（进回收站）/ trash / restore / purge
  review: {
    root: () => ipcRenderer.invoke('review:root'),
    files: (rel) => ipcRenderer.invoke('review:files', rel),
    read: (rel) => ipcRenderer.invoke('review:read', rel),
    create: (args) => ipcRenderer.invoke('review:create', args || {}),
    write: (args) => ipcRenderer.invoke('review:write', args || {}),
    rename: (args) => ipcRenderer.invoke('review:rename', args || {}),
    remove: (args) => ipcRenderer.invoke('review:delete', args || {}),
    trash: () => ipcRenderer.invoke('review:trash'),
    restore: (id) => ipcRenderer.invoke('review:restore', id),
    purge: (id) => ipcRenderer.invoke('review:purge', id),
    emptyTrash: () => ipcRenderer.invoke('review:empty-trash'),
    // 2026-12-03：自动复盘（变化触发）——状态条 / 手动跑一次 / 最新一篇；执行日志走 功能台「自动复盘日志」
    autoStatus: () => ipcRenderer.invoke('review:auto-status'),
    autoRun: () => ipcRenderer.invoke('review:auto-run'),
    latest: () => ipcRenderer.invoke('review:latest')
  },
  // ---- 股市场景：自选 / 持仓 / 成交 / 费率 / 报价 / K线 / 板块 / 账户 / 榜单 ----
  // 记忆与会话不在这里：归引擎（一条主会话 + 场景记忆），不再存第二套
  stock: {
    watch: {
      set: (code, name) => ipcRenderer.invoke('stock:watch:set', code, name),
      list: () => ipcRenderer.invoke('stock:watch:list'),
      remove: (code) => ipcRenderer.invoke('stock:watch:remove', code)
    },
    pos: {
      set: (code, name, shares, cost) => ipcRenderer.invoke('stock:pos:set', code, name, shares, cost),
      list: () => ipcRenderer.invoke('stock:pos:list'),
      update: (code, patch) => ipcRenderer.invoke('stock:pos:update', code, patch),
      remove: (code) => ipcRenderer.invoke('stock:pos:remove', code)
    },
    trade: {
      buy: (code, name, shares, price) => ipcRenderer.invoke('stock:trade:buy', code, name, shares, price),
      sell: (code, name, shares, price) => ipcRenderer.invoke('stock:trade:sell', code, name, shares, price),
      close: (code, price) => ipcRenderer.invoke('stock:trade:close', code, price),
      list: (limit) => ipcRenderer.invoke('stock:trade:list', limit),
      stats: () => ipcRenderer.invoke('stock:trade:stats')
    },
    // 模拟盘（第一版核心）：开户 / 入金出金 / 试算 / 下单 / 成交记录
    // 下单与试算的价格由主进程现取（渲染层不自己拿价，避免面板 12.30、报单 12.28）
    sim: {
      account: () => ipcRenderer.invoke('stock:sim:account'),
      open: (initial) => ipcRenderer.invoke('stock:sim:open', initial),
      deposit: (amount) => ipcRenderer.invoke('stock:sim:deposit', amount),
      withdraw: (amount) => ipcRenderer.invoke('stock:sim:withdraw', amount),
      reset: () => ipcRenderer.invoke('stock:sim:reset'),
      orders: (limit) => ipcRenderer.invoke('stock:sim:orders', limit),
      preview: (order) => ipcRenderer.invoke('stock:sim:preview', order),
      order: (order) => ipcRenderer.invoke('stock:sim:order', order),
      replay: (code, amount, days) => ipcRenderer.invoke('stock:sim:replay', code, amount, days)
    },
    // 费率设置（同花顺口径：佣金/印花税/过户费）
    fee: {
      get: () => ipcRenderer.invoke('stock:fee:get'),
      set: (patch) => ipcRenderer.invoke('stock:fee:set', patch)
    },
    acct: {
      init: (amount) => ipcRenderer.invoke('stock:acct:init', amount),
      cash: () => ipcRenderer.invoke('stock:acct:cash'),
      account: () => ipcRenderer.invoke('stock:acct:account'),
      setCash: (amount) => ipcRenderer.invoke('stock:acct:set-cash', amount),
      setTotal: (amount) => ipcRenderer.invoke('stock:acct:set-total', amount),
      adjust: (delta) => ipcRenderer.invoke('stock:acct:adjust', delta),
      snapshot: (snap) => ipcRenderer.invoke('stock:acct:snapshot', snap),
      snapshots: (limit) => ipcRenderer.invoke('stock:acct:snapshots', limit)
    },
    quote: {
      cache: (code, payload) => ipcRenderer.invoke('stock:quote:cache', code, payload),
      latest: (code) => ipcRenderer.invoke('stock:quote:latest', code),
      realtime: (codes) => ipcRenderer.invoke('stock:quote:realtime', codes)
    },
    kline: {
      cache: (code, period, payload) => ipcRenderer.invoke('stock:kline:cache', code, period, payload),
      latest: (code, period) => ipcRenderer.invoke('stock:kline:latest', code, period),
      history: (code, period, count, force) => ipcRenderer.invoke('stock:kline:history', code, period, count, force),
      batch: (codes, count) => ipcRenderer.invoke('stock:kline:batch', codes, count)
    },
    script: {
      // 2026-12-03 下线：渲染层跑任意 Python 脚本等于一个后门面
      run: () => Promise.resolve({ ok: false, out: '', err: 'stock:script:run 已下线（不再支持渲染层跑任意脚本）' })
    },
    market: {
      rank: (opts) => ipcRenderer.invoke('stock:market:rank', opts),
      rankCached: (type) => ipcRenderer.invoke('stock:market:rankCached', type)
    },
    sector: {
      // 板块每日快照（趋势看板历史）：set 批量写当天各板块概况；get 读某市场某日全部；history 读某板块近 N 天
      setDaily: (market, date, snapshots) => ipcRenderer.invoke('stock:sector:daily:set', market, date, snapshots),
      getDaily: (market, date) => ipcRenderer.invoke('stock:sector:daily:get', market, date),
      history: (market, sectorId, limit) => ipcRenderer.invoke('stock:sector:daily:history', market, sectorId, limit)
    }
  },
  // ---- OA 运维场景（与股票完全隔离：chat/mem 强制 scenario='oa-ops'，前端无法串到股票数据）----
  oa: {
    status: (force) => ipcRenderer.invoke('oa:status', force),
    logs: (limit) => ipcRenderer.invoke('oa:logs', limit),
    files: (base, force) => ipcRenderer.invoke('oa:files', base, force),
    filesLocal: (p, opts) => ipcRenderer.invoke('oa:files:local', p, opts),
    dragStart: (filePath) => ipcRenderer.send('oa:dragstart', filePath),
    openFolder: (dir) => ipcRenderer.invoke('oa:openFolder', dir),
    openPath: (p) => ipcRenderer.invoke('oa:openPath', p),
    image: (p) => ipcRenderer.invoke('oa:image', p),
    download: (remotePath, localDir) => ipcRenderer.invoke('oa:download', remotePath, localDir),
    sync: {
      status: (force) => ipcRenderer.invoke('oa:sync:status', force),
      push: (key, via) => ipcRenderer.invoke('oa:sync:push', key, via),
      pull: (key, via) => ipcRenderer.invoke('oa:sync:pull', key, via)
    },
    perms: {
      get: () => ipcRenderer.invoke('oa:ai:perms'),
      set: (p) => ipcRenderer.invoke('oa:ai:perms:set', p)
    },
    web: {
      list: () => ipcRenderer.invoke('oa:web:list'),
      check: (urls, force) => ipcRenderer.invoke('oa:web:check', urls, force),
      open: (url) => ipcRenderer.invoke('oa:open', url),
      // 「手机预览」= 400×830 独立窗口 + 独立配置目录（记住登录），配方同 界面预览\打开*.bat
      appWindow: (which) => ipcRenderer.invoke('oa:appWindow', which),
      // ★ 2026-09-23 预览窗口「置顶」开关：置顶后始终浮在最上层（边聊天边看预览）
      appWindowPin: (which, on) => ipcRenderer.invoke('oa:appWindow:pin', which, on),
      appWindowPinState: (which) => ipcRenderer.invoke('oa:appWindow:pinState', which)
    },
    setScenario: (sid) => ipcRenderer.invoke('oa:set-scenario', sid),
    action: {
      list: () => ipcRenderer.invoke('oa:action:list'),
      run: (id) => ipcRenderer.invoke('oa:action:run', id)
    },
    shell: {
      exec: (cmd) => ipcRenderer.invoke('oa:shell:exec', cmd),
      history: (limit) => ipcRenderer.invoke('oa:shell:history', limit)
    },
    agent: {
      dequeue: () => ipcRenderer.invoke('oa:agent:dequeue'),
      ack: (r) => ipcRenderer.invoke('oa:agent:ack', r)
    },
    config: {
      get: (key) => ipcRenderer.invoke('oa:config:get', key),
      set: (key, value) => ipcRenderer.invoke('oa:config:set', key, value)
    },
    ssh: {
      status: () => ipcRenderer.invoke('oa:ssh:status')
    },
    code: {
      read: (rel) => ipcRenderer.invoke('oa:code:read', rel),
      write: (rel, content) => ipcRenderer.invoke('oa:code:write', rel, content)
    },
    // 2026-12-03：OA 的 chat / mem 已随 stock:chat:* / stock:mem:* 一起下线 ——
    // 会话与记忆归引擎，渲染层不再有第二套存储；OA 场景本身也已不在 scenarios 里。
  },
  // 插件 / 模型 面板（只读，数据来自项目文件夹）
  plugins: {
    list: () => ipcRenderer.invoke('plugins:list')
  },
  models: {
    list: () => ipcRenderer.invoke('models:list'),
    // 模型平台控制台（2026-12-03）：充值 / 余额 / API 接入的元数据与系统浏览器兜底
    consoles: () => ipcRenderer.invoke('models:consoles'),
    openConsole: (id, which) => ipcRenderer.invoke('models:open-console', id, which || 'console')
  },
  // 顶栏状态区（2026-10-16 新增，只给 renderer\topbar-status.js 用；老宿主没这组 IPC 时那边自动不显示）
  topbar: {
    pending: () => ipcRenderer.invoke('topbar:pending'),
    petTodo: (args) => ipcRenderer.invoke('topbar:pet-todo', args || {}),
    snapshots: () => ipcRenderer.invoke('topbar:snapshots'),
    snapshot: () => ipcRenderer.invoke('topbar:snapshot'),
    restore: (name) => ipcRenderer.invoke('topbar:restore', name),
    engineStatus: () => ipcRenderer.invoke('topbar:engine-status'),
    engineSnapshot: () => ipcRenderer.invoke('topbar:engine-snapshot'),
    engineRestore: () => ipcRenderer.invoke('topbar:engine-restore'),
    // 2026-10-24：引擎回退也留 5 代、可挑任意一代回（工具侧 --list / --restore-gen）
    engineGens: () => ipcRenderer.invoke('topbar:engine-gens'),
    engineRestoreGen: (gen) => ipcRenderer.invoke('topbar:engine-restore-gen', gen),
    // 2026-11-12：环境适配（整台工作台的属性：本机路径 / 私有插件落位 / 会话 / 端口）
    envCheck: () => ipcRenderer.invoke('topbar:env-check'),
    envApply: () => ipcRenderer.invoke('topbar:env-apply'),
    // 2026-11-13：记忆包（可移植性安全网：打包/核对/恢复/升版，工具 = 工具\memory-bundle.mjs）
    memPackages: () => ipcRenderer.invoke('topbar:mem-packages'),
    memPack: () => ipcRenderer.invoke('topbar:mem-pack'),
    memCheck: (pkgName) => ipcRenderer.invoke('topbar:mem-check', pkgName || ''),
    memRestore: (pkgName) => ipcRenderer.invoke('topbar:mem-restore', pkgName || ''),
    memSchema: () => ipcRenderer.invoke('topbar:mem-schema'),
    // 2026-11-13：引擎更新（版本级：查版本 / 下载装配 / 换入 / 退回某一版）。
    //   工具侧只认 registry 的 dist-tags，不指定版本号；apply 与 rollback 会关掉工作台再重开。
    updateStatus: () => ipcRenderer.invoke('topbar:update-status'),
    updateCheck: () => ipcRenderer.invoke('topbar:update-check'),
    updatePrepare: (ver) => ipcRenderer.invoke('topbar:update-prepare', ver),
    updateApply: (ver) => ipcRenderer.invoke('topbar:update-apply', ver),
    updateRollback: (name) => ipcRenderer.invoke('topbar:update-rollback', name),
    updateClean: (keep) => ipcRenderer.invoke('topbar:update-clean', keep),
    // 2026-11-13：自动检查归壳自己（启动后查一次 + 每 6 小时看一眼，24 小时内不重复联网）。
    //   updateLast 只读上次落盘的结果，所以面板一展开就知道有没有新版，不用等一次网络往返。
    updateLast: () => ipcRenderer.invoke('topbar:update-last'),
    updateAuto: (force) => ipcRenderer.invoke('topbar:update-auto', force),
    // 主进程主动推的提示（升级/崩溃保险自动回退后用它告诉用户）
    onToast: (cb) => { ipcRenderer.on('topbar:toast', (e, v) => cb(v)); },
    open: (p) => ipcRenderer.invoke('topbar:open', p),
    // 最近打开的文件夹（读 Windows「最近使用」记录，只读；2026-10-16 加）
    recentFolders: () => ipcRenderer.invoke('topbar:recent-folders')
  },
  // 工具清单（2026-10-21）：顶栏 🛠 面板读 data\工具清单.json
  toolsCatalog: () => ipcRenderer.invoke('tools:catalog'),
  // ---- 功能台（2026-11-14）：场景「工作台控制台」用 ----
  // 把原来只能命令行的功能（省token/守卫/记忆回响开关、近期/人格/通道记忆、发布前检查、
  // 各层自检、人格引用同步、发消息、会话改名、生图、资产检查、打发布包）接出按钮与配置。
  // 缺这个命名空间 = 主进程/preload 还是旧的 ⇒ 面板显示「重启一次工作台」，不假装能用。
  feature: {
    list: () => ipcRenderer.invoke('feature:list'),
    status: () => ipcRenderer.invoke('feature:status'),
    run: (id, action, inputs) => ipcRenderer.invoke('feature:run', id, action, inputs),
    configGet: () => ipcRenderer.invoke('feature:config:get'),
    configSet: (patch) => ipcRenderer.invoke('feature:config:set', patch),
    kill: (id, actionId) => ipcRenderer.invoke('feature:kill', id, actionId)
  },
  // ---- 内置网页版 AI 桥（2026-09-21 第 10 轮）：把任务派给顶栏那 5 个免费网页版 ----
  // 会话侧入口：HTTP 127.0.0.1:31239/webai/ask，或 node scripts\webai.mjs ask <key> "问题"
  // onTask 只**替换回调**：真正的 ipcRenderer 监听在文件末尾只注册一次 ⇒ 渲染层被「⟳」重跑多少遍，
  // 都不会出现"同一个任务被处理两次"（旧闭包自然作废）。
  webai: {
    ask: (key, text, opts) => ipcRenderer.invoke('webai:ask', key, text, opts),
    claim: (id) => ipcRenderer.invoke('webai:claim', id),
    done: (id, r) => ipcRenderer.invoke('webai:done', id, r),
    state: () => ipcRenderer.invoke('webai:state'),
    // v3.17：窗口加载完就申报自己那份桥的版本。主进程只把活派给"版本相等"的窗口 ——
    // 这样分屏/分离窗口里那份**旧桥**永远抢不到活（它不会申报，也不会抢到单）。
    bridge: (ver) => ipcRenderer.invoke('webai:bridge', ver),
    who: () => ipcRenderer.invoke('webai:who'),
    onTask: (cb) => { webAiTaskCb = (typeof cb === 'function') ? cb : null; }
  },
  // 窗口控制（自定义标题栏）
  minimize: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
  isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  close: () => ipcRenderer.invoke('window:close'),
  // 多窗口（场景分离）：我是谁 / 把场景弹出成独立窗口 / 哪些场景已分离
  win: {
    info: () => ipcRenderer.invoke('window:info'),
    scenes: () => ipcRenderer.invoke('window:scenes'),
    openScene: (sceneId) => ipcRenderer.invoke('window:open-scene', sceneId),
    closeSelf: () => ipcRenderer.invoke('window:close-self'),
    onChanged: (cb) => { ipcRenderer.on('windows:changed', (e, v) => cb(v)); }
  }
});

// 网页版 AI 桥：**单分发器**（整个 preload 生命周期只注册这一个监听）
ipcRenderer.on('webai:task', (e, t) => {
  if (typeof webAiTaskCb === 'function') {
    try { webAiTaskCb(t); } catch (err) { console.error('[webai] 任务处理异常', err); }
  } else {
    console.warn('[webai] 收到任务但渲染层还没注册回调（renderer\\webai-bridge.js 没加载？）', t && t.id);
  }
});
