// engine-lifecycle.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 29）
//
// 引擎的整条命：从「启动页进度」到「进程起来 / 起来了没 / 怎么关」。
//
// 一圈的顺序（改这里前先读一遍）：
//   1. sendBoot()  把启动页进度推给渲染层（lastBoot 就是当前那一条）
//   2. startServer() 探端口 → 挑启动方式（内置 CLI / pnpm / 直起 node）→ spawn → wireServerProc 收日志 → 等 token
//   3. engineIsForeign 为真表示端口上是别人起的引擎（不是本壳的娃）⇒ 关停不碰它
//   4. killServer() 关自己的娃（taskkill /T 连子进程一起）
//
// ⚠ serverProc / harnessToken 的**声明留在 main.js**：段外还有 19 处读它们，且更早的 ctx（scriptEnv）也要用。
//   这里只经 get/set 改值，绝不自己再声明一份 —— 两份状态会让「引擎起来了但 token 读不到」这类鬼故事复现。
// ⚠ installEngineThenStart 在 engine-download.js，方向是「它调 startServer」。这里是反向依赖（startServer 里
//   「发现本地包自动装」要复用它），不靠 require 互引，由 main 用 runInstall 中转。
// ⚠ 本段任何东西都跑在启动链最前面：这里抛异常 = 白屏，且日志都出不来。

module.exports = function register(ctx) {
  const fs = ctx.fs;
  const path = ctx.path;
  const log = ctx.log;
  const warnOnce = ctx.warnOnce;
  const spawn = ctx.spawn;
  const spawnSync = ctx.spawnSync;
  const http = ctx.http;
  const __dirname = ctx.__dirname;
  const HARNESS_DIR = ctx.HARNESS_DIR;
  const SHELL_DATA_DIR = ctx.SHELL_DATA_DIR;
  const DSH_HOME = ctx.DSH_HOME;
  const PACKAGED = ctx.PACKAGED;
  const DATA_HOME = ctx.DATA_HOME;
  const MACHINE_FILE_EARLY = ctx.MACHINE_FILE_EARLY;
  const WORKSPACE_DIR = ctx.WORKSPACE_DIR;
  const DSH_PORT = ctx.DSH_PORT;
  const PNPM_CMD = ctx.PNPM_CMD;
  const NPM_BIN = ctx.NPM_BIN;
  const SITE_PORT = ctx.SITE_PORT;
  const engineBoot = ctx.engineBoot;
  const LOG_FILE = ctx.LOG_FILE;
  // 缓存体检「每进程只排一次」的闸：只有本模块用，状态就归本模块。
  //   2026-12-02 前它是 main.js 的 let、按值传进来又被 const 接住 ⇒ 一赋值就抛
  //   TypeError: Assignment to constant variable，引擎明明 ready 了整壳仍判启动失败。
  let cacheHintScheduled = false;
  const getTopbarSvc = ctx.getTopbarSvc;
  const maybeHintCacheSize = ctx.maybeHintCacheSize;
  const broadcast = ctx.broadcast;
  const autoMaint = ctx.autoMaint;
  const probe = ctx.probe;
  const sleep = ctx.sleep;
  const captureToken = ctx.captureToken;
  const getHarnessToken = ctx.getHarnessToken;
  const setHarnessToken = ctx.setHarnessToken;
  const getServerProc = ctx.getServerProc;
  const setServerProc = ctx.setServerProc;
  const runInstall = ctx.runInstall;
  const setDownloading = ctx.setDownloading;
  // 引擎 token 的取法只认 `工具\engine-token.mjs`（DSH_TOKEN → .web-token 校验 port → 日志回退）。
  //   2026-12-02（审查包 P2-5）：原来这里只拿正则翻 server.log，而日志从 2026-11-14 起就被脱敏成
  //   `token=***` ⇒ 复用「自己曾经拉起过」的引擎时永远取不到 token，聊天和定时任务全哑。
  //   不再重写一份：require 那个 .mjs（Node ≥22.12 原生支持 require(esm)），保持唯一真源。
  const engineTokens = require('../工具/engine-token.mjs').engineTokens;

  // ---- 启动进度（渲染层加载页用）----
  let lastBoot = { stage: 'init', pct: 0, text: '准备中…', detail: '', ts: Date.now() };
  function sendBoot(patch) {
    lastBoot = Object.assign({}, lastBoot, patch, { ts: Date.now() });
    try { broadcast('boot:progress', lastBoot); } catch (e) { warnOnce("main", e) }
    return lastBoot;
  }

  // 已构建的 CLI 入口：可跳过 cmd.exe → pnpm → tsx 三层转译，作为 pnpm 起不来时的兜底
  // 2026-11-14：原来只认源码版 apps/cli/lib/bin.js，打包版引擎（引擎/lib/bin.js）命中不到 ⇒ 兜底永远不可用。
  //   现在两套布局都认，与 selfcheck.mjs 的 ENGINE_BINS 同源。
  //   ⚠ 实测（见下方 plans 处注释）本机 pnpm 比内置入口更快，所以它只当兜底、不再排第一。
  const CLI_CANDS = [
    path.join(HARNESS_DIR, 'apps', 'cli', 'lib', 'bin.js'),   // 源码版
    path.join(HARNESS_DIR, 'lib', 'bin.js')                    // 打包版
  ];
  // ⚠ 这个函数必须每次现算：安装版首启是「先缺引擎 → 运行中装好 → 再启动」，
  //   模块加载时算成常量会把路径钉在 apps/cli/lib/bin.js（打包版永远命中不到）⇒ 装好也走 pnpm。
  function cliBuiltNow() {
    for (const p of CLI_CANDS) { try { if (fs.existsSync(p)) return p; } catch (e) { warnOnce('main', e) } }
    return CLI_CANDS[0];
  }

  // 引擎来源：默认用随壳分发的 bundled 引擎，开了 fork 才用自定义引擎。
  // 为什么要开关：fork 版是二次开发用的（带 workbench 定制层），出问题时必须能一条配置切回去，
  //   不允许靠改代码回滚。优先级：env > 机器配置.json > 默认 bundled。
  // 为什么 fork 失败不能回落到 bundled：那会让界面跑着另一个引擎而用户以为在用 fork，
  //   比直接起不来更糟。所以 fork 模式下 plans 只有一条，失败就明确报错。
  function engineLaunch() {
    let cfg = {};
    try {
      const f = process.env.DSH_MACHINE_FILE || path.join(__dirname, '..', '引擎数据', '.dsh', '机器配置.json');
      cfg = JSON.parse(fs.readFileSync(f, 'utf8')) || {};
    } catch (e) { warnOnce('main', e) }
    const bundled = {
      variant: 'bundled', cwd: HARNESS_DIR, bin: cliBuiltNow(), needsTsx: false, dir: HARNESS_DIR,
      version: String(cfg.engineVersion || '')
    };
    const want = String(process.env.DSH_ENGINE_VARIANT || cfg.engineVariant || 'bundled').toLowerCase();
    if (want !== 'fork') return bundled;
    const dir = String(process.env.DSH_ENGINE_FORK_DIR || cfg.forkEngineDir || '').trim();
    if (!dir || !fs.existsSync(dir)) {
      log('[boot] 配了 fork 但目录不在：' + (dir || '(没配 forkEngineDir)') + ' ⇒ 退回 bundled');
      return Object.assign({}, bundled, { fallbackWhy: 'fork 目录不存在' });
    }
    // 版本号从 fork 自己的 package.json 现读：导出清单里的「引擎版本」要跟真跑的一致
    let version = '';
    try { version = String(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version || '') } catch (e) { warnOnce('main', e) }
    // 优先构建产物（快）；没有就跑 TS 源码（tsx 现转译，慢但不用先 build）
    const profile = String(process.env.DSH_ENGINE_PROFILE || cfg.forkEngineProfile || 'workbench').trim();
    const built = path.join(dir, 'apps', 'cli', 'lib', 'bin.js');
    if (fs.existsSync(built)) return { variant: 'fork', cwd: dir, bin: built, needsTsx: false, dir, profile, version };
    const src = path.join(dir, 'apps', 'cli', 'src', 'bin.ts');
    if (fs.existsSync(src)) return { variant: 'fork', cwd: dir, bin: src, needsTsx: true, dir, profile, version };
    log('[boot] fork 目录里既没构建产物也没源码入口 ⇒ 退回 bundled：' + dir);
    return Object.assign({}, bundled, { fallbackWhy: 'fork 入口不存在' });
  }

  function serverSpawnEnv() {
    const env = Object.assign({}, process.env);
    env.Path = NPM_BIN + ';' + (env.Path || '');
    // DSH_HOME 显式指向 D 盘项目目录（数据盘隔离：会话/存储/缓存绝不落 C 盘）。
    // 不设置的话 dsh 默认用 <用户目录>\<user>\.dsh，导致历史会话在界面里"消失"。
    env.DSH_HOME = DSH_HOME;
    env.DSH_MACHINE_FILE = process.env.DSH_MACHINE_FILE || MACHINE_FILE_EARLY;
    env.DSH_WORKSPACE = process.env.DSH_WORKSPACE || WORKSPACE_DIR;
    // 2026-12-06：干活会话全权限（danger-full-access），不弹手动审批；与 profile patch 的
    // permission.defaultPreset 双保险（env 是上游 shell 执行器的后备值）。已在完全访问模式下。
    env.DSH_PERMISSION_MODE = process.env.DSH_PERMISSION_MODE || 'danger-full-access';
    // workbench 定制层的三处入参（bundled 引擎忽略它们，fork 引擎靠它读真源）
    env.WORKBENCH_MEMORY_ROOT = process.env.WORKBENCH_MEMORY_ROOT || path.join(DSH_HOME, '场景记忆');
    // 共享契约包：插件只从这里 require 路径 / JSON / 版本，不再反向 require 外壳业务模块。
    // 安装版放在 resources/共享（extraResources），源码版在 外壳/../共享；两种布局都按实际根算。
    env.WORKBENCH_SHARED_DIR = process.env.WORKBENCH_SHARED_DIR || (PACKAGED
      ? path.join(process.resourcesPath, '共享', 'contracts')
      : path.join(__dirname, '..', '共享', 'contracts'));
    env.WORKBENCH_PET_SETTINGS = process.env.WORKBENCH_PET_SETTINGS || path.join(SHELL_DATA_DIR, 'pet', '设置.json');
    env.WORKBENCH_CAPABILITY_OUT = process.env.WORKBENCH_CAPABILITY_OUT || path.join(SHELL_DATA_DIR, '引擎能力.json');
    // 「现在在哪个工位」：壳在切场景时写，场景记忆插件读它决定注入哪份 §〇 + 场景卡。
    // 8 个面板共用一条会话（一个人），靠这一条区分当前工作面；不写就回落 preset 里的静态 sceneDir。
    env.WORKBENCH_SCENE_STATE = process.env.WORKBENCH_SCENE_STATE || path.join(SHELL_DATA_DIR, '当前场景.json');
    // 股市场景：引擎插件的行情工具必须读同一份库、调同一份抓取实现，否则面板与 AI 的数字会两套。
    // market.db 由壳的 stock-store 建；market-source.js 是壳里那一份（唯一实现，别在引擎侧再抄一遍）。
    env.WORKBENCH_STOCK_DB = process.env.WORKBENCH_STOCK_DB || path.join(SHELL_DATA_DIR, 'market.db');
    env.WORKBENCH_MARKET_SOURCE = process.env.WORKBENCH_MARKET_SOURCE || path.join(__dirname, 'market-source.js');
    // 模拟下单只有一份实现（壳里 stock-store.js）：插件下单与面板下单必须同一套规则、同一个库，
    // 否则 AI 说「买 100 股」和面板点「买入」会各算一套费用。插件按 env 拿路径 require。
    env.WORKBENCH_STOCK_STORE = process.env.WORKBENCH_STOCK_STORE || path.join(__dirname, 'stock-store.js');
    // 引擎根与外壳目录：workbench-market 插件靠它解析 @deepseek-ai/dsh-tools 与行情抓取实现
    // （profile 是 pnpm 虚拟仓，裸 import 解析不到 dsh-tools，会在挂 preset 时就抛）
    env.WORKBENCH_ENGINE_ROOT = process.env.WORKBENCH_ENGINE_ROOT || engineLaunch().dir;
    env.WORKBENCH_SHELL_DIR = process.env.WORKBENCH_SHELL_DIR || __dirname;
    // 导出清单里的「引擎版本」要跟真跑的一致：fork 版从它自己的 package.json 读
    env.DSH_ENGINE_VERSION = process.env.DSH_ENGINE_VERSION || engineLaunch().version;
    return env;
  }

  // 统一挂上 stdout/stderr/exit 处理（解析 token + 写日志）
  function wireServerProc(proc) {
    proc.stdout.on('data', function (d) {
      const s = String(d);
      captureToken(s);
      log('[out] ' + s.trim());
    });
    proc.stderr.on('data', function (d) {
      const s = String(d);
      captureToken(s);
      log('[err] ' + s.trim());
    });
    proc.on('exit', function (code) { log('[server exited] code=' + code); });
    return proc;
  }

  // 解析可用的 node 可执行文件（优先系统 node，其次 Electron 以纯 Node 模式运行自身）
  // harness 要求 node ^22.19 || >=24
  let cachedNodeExe = null;
  function resolveNodeExe() {
    if (cachedNodeExe !== null) return cachedNodeExe;
    cachedNodeExe = '';
    if (process.env.DSH_NODE) {
      try { if (fs.statSync(process.env.DSH_NODE).isFile()) { cachedNodeExe = process.env.DSH_NODE; return cachedNodeExe; } } catch (e) { warnOnce("main", e) }
    }
    // 2026-11-14 修：自检按 机器配置.json 的 nodeExe 判 Node 版本（引擎要求 >=24.9），主进程却只扫 PATH
    //   ⇒ PATH 里先命中 22.x（沙箱 / 旧装 / 别的工具自带）时，引擎跑在低版本 node 上而自检仍是绿的。
    //   顺序固定为：DSH_NODE > 机器配置 nodeExe > PATH > Electron 内置 Node。
    try {
      const cfgFile = process.env.DSH_MACHINE_FILE || path.join(__dirname, '..', '引擎数据', '.dsh', '机器配置.json');
      const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
      if (cfg && cfg.nodeExe && fs.statSync(cfg.nodeExe).isFile()) { cachedNodeExe = cfg.nodeExe; return cachedNodeExe; }
    } catch (e) { warnOnce("main", e) }
    // 安装版：PATH 里的 Node 版本不可控（旧装 / 别的工具自带 22.x），而 Electron 自带 24.18 已满足
    //   `engines.node >=24.9`。所以不进 PATH，直接返回空串 ⇒ 调用方用 ELECTRON_RUN_AS_NODE 跑。
    if (PACKAGED) {
      log('[boot] 安装版使用 Electron 内置 Node（24.18），不扫 PATH');
      return cachedNodeExe;
    }
    const dirs = String(process.env.Path || process.env.PATH || '').split(path.delimiter).filter(Boolean);
    for (const d of dirs) {
      const p = path.join(d, 'node.exe');
      try { if (fs.statSync(p).isFile()) { cachedNodeExe = p; return cachedNodeExe; } } catch (e) { warnOnce("main", e) }
    }
    log('[boot] 未找到系统 node，将用 Electron 的 Node 模式直跑');
    return cachedNodeExe;
  }

  // 方式一（首选）：直跑入口（无 cmd / 无 pnpm）；fork 引擎可能还要 tsx 现转译
  function spawnServerDirect() {
    const env = serverSpawnEnv();
    const nodeExe = resolveNodeExe();
    const L = engineLaunch();
    // 两种引擎的启动参数不同，别混：
    //   bundled  → `dsh web ...`（web 是 app 名）
    //   fork     → `dsh --profile workbench ...`（profile 自己决定 surface；把 web 跟在
    //              --profile 后面会被当成多余参数报 too many arguments，实测踩过）
    const tail = L.variant === 'fork'
      ? ['--profile', L.profile, '--no-open', '--port', DSH_PORT]
      : ['web', '--no-open', '--port', DSH_PORT];
    let cmd, args;
    if (nodeExe) {
      cmd = nodeExe;
    } else {
      // Electron 二进制以纯 Node 运行（内置 Node 24.18，满足 engines 要求）
      env.ELECTRON_RUN_AS_NODE = '1';
      cmd = process.execPath;
    }
    args = (L.needsTsx ? ['--import', 'tsx/esm', L.bin] : [L.bin]).concat(tail);
    log('[boot] direct(' + L.variant + '): ' + cmd + ' ' + args.join(' '));
    return wireServerProc(spawn(cmd, args, {
      cwd: L.cwd,
      env: env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    }));
  }

  // 方式二（兜底）：原来的 pnpm 脚本（走 tsx 实时转译，慢但兼容性最好）
  function spawnServerPnpm() {
    return wireServerProc(spawn('cmd.exe', ['/c', PNPM_CMD + ' dsh web --no-open --port ' + DSH_PORT], {
      cwd: HARNESS_DIR,
      env: serverSpawnEnv(),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    }));
  }

  // 引擎是不是**别人**拉起来的（我们只是复用）：
  //   true ⇒ 我们看不到它启动时打印的 token，日志历史里的 token 也只对"我们自己拉起的那次"有效；
  //   引擎在外部重启后旧 token 立刻失效（实测白屏 `dsh web authentication required`）。
  //   所以复用外部引擎时，主界面改走本机保命入口 `http://127.0.0.1:<SITE_PORT>/chat`（实时用当前 token 跳转）。
  let engineIsForeign = false
  let engineAutoLocalTried = false
  const LOCAL_ENGINE_DIRS = [
    path.join(path.dirname(process.execPath), '引擎包'),
    path.join(DATA_HOME, '引擎包')
  ]
  const BOOT_FAIL_FILE = path.join(SHELL_DATA_DIR, 'engine-boot-fail.json')

  function bumpBootFail() {
    let n = 0
    try { n = Number(JSON.parse(fs.readFileSync(BOOT_FAIL_FILE, 'utf8')).count) || 0 } catch { /* first */ }
    n += 1
    try { fs.writeFileSync(BOOT_FAIL_FILE, JSON.stringify({ count: n, at: new Date().toISOString() }, null, 2) + '\n', 'utf8') } catch { /* ignore */ }
    return n
  }
  function resetBootFail() {
    try { fs.writeFileSync(BOOT_FAIL_FILE, JSON.stringify({ count: 0, at: new Date().toISOString() }, null, 2) + '\n', 'utf8') } catch { /* ignore */ }
  }

  /**
   * 引擎成功启动后，把当前配置标成“正常点”（2026-10-21 宿主：升级卡死后要能回到上次能用）。
   * 只备份 17 个启动配置，不碰源码/构建；失败静默，不影响启动。
   */
  function markEngineGood() {
    try {
      const tool = path.join(__dirname, '..', '工具', 'engine-snapshot.mjs');
      if (!fs.existsSync(tool)) return;
      getTopbarSvc().topbarRunAsync(tool, ['--save', '--quiet'], 120000).then(function (r) {
        if (r && r.ok) log('[engine] 已更新“正常点”配置快照');
        else log('[engine] 正常点快照失败: ' + String((r && r.out) || '').slice(0, 160));
      });
    } catch (e) { log('[engine] 正常点快照异常: ' + String((e && e.message) || e)); }
  }

  async function startServer() {
    sendBoot({ stage: 'check', pct: 6, text: '检查引擎状态…', detail: '' });
    if (await probe()) {
      log('reuse: port already listening');
      engineIsForeign = true;
      // 端口已在监听时，token 按 engine-token.mjs 的顺序取：env → .web-token（校验 port）→ 日志回退。
      //   .web-token 是壳每次捕获都写一份的本机凭据；端口对不上就不用，免得串到另一个 DSH 实例。
      if (!getHarnessToken()) {
        let cands = [];
        try {
          cands = engineTokens(LOG_FILE, DSH_PORT) || [];
        } catch (e) {
          log('[engine] 复用引擎时取 token 失败: ' + String((e && e.message) || e));
        }
        if (cands.length) {
          setHarnessToken(cands[0]);
          process.env.DSH_TOKEN = cands[0];
          log('[engine] 复用引擎：已从 .web-token / 环境取到 token');
        } else {
          log('[engine] 复用引擎：没有可用的 token（.web-token 缺失或端口不符）⇒ 主界面走 /chat 保命入口');
        }
      }
      log('[engine] 复用外部引擎 ⇒ 主界面走保命入口 http://127.0.0.1:' + SITE_PORT + '/chat（token 每次实时转发，永远是最新的）');
      sendBoot({ stage: 'ready', pct: 92, text: '引擎已就绪', detail: '复用正在运行的实例' });
      resetBootFail();
      markEngineGood();
      return true;
    }
    // 2026-11-20 首启 / 安装包：引擎目录空着时，下面两套启动方式都注定失败
    //   （pnpm 脚本要本机 pnpm；内置入口要 引擎\lib\bin.js）⇒ 不空转 90 秒，直接把启动页交给「下载引擎」。
    //   下载完成后由 engine:download / boot:retry 重新进本函数。
    const eng = engineBoot.detect(HARNESS_DIR);
    if (!eng.ok) {
      log('[engine] 未就位：' + eng.text + '（' + HARNESS_DIR + '）');
      // 1. 安装器会把安装器同目录的 引擎-*.tar.gz 拷到 安装目录\引擎包\；
      //    数据根也允许预置一份（%LOCALAPPDATA%\胡闹的工作台\引擎包）。找到就直接装，不再让用户手点选包。
      const localPkg = engineBoot.findLocalPackage(LOCAL_ENGINE_DIRS);
      if (localPkg && !engineAutoLocalTried) {
        engineAutoLocalTried = true;
        setDownloading(true);
        log('[engine] 发现本地引擎包：' + localPkg.file + '（' + (localPkg.bytes / 1048576).toFixed(1) + ' MB）');
        sendBoot({
          stage: 'engine-install', pct: 0,
          text: '发现本地引擎包，正在校验…',
          detail: localPkg.name
        });
        (async function () {
          try {
            const sha = await engineBoot.sha256File(localPkg.file, function (p) {
              sendBoot({
                stage: 'engine-install', pct: Math.round((p.pct || 0) * 0.8),
                text: '校验本地引擎包…',
                detail: localPkg.name + ' · ' + (p.bytes / 1048576).toFixed(1) + ' MB'
              });
            });
            log('[engine] 本地包校验完成（sha256 ' + sha.slice(0, 12) + '…），开始解包安装');
            const r = await runInstall({ ok: true, url: localPkg.file, sha256: sha, version: '', origin: ['local-auto'] }, true);
            if (r && r.ok) {
              log('[engine] 本地引擎包装好：v' + (r.version || '?') + '，清理安装包副本');
              try { fs.unlinkSync(localPkg.file); } catch (e) { log('[engine] 安装包副本删不掉（不挡运行）：' + e.message); }
              try { fs.rmdirSync(path.dirname(localPkg.file)); } catch (e) { log('[engine] 引擎包目录还有别的文件，保留：' + e.message); }
            } else {
              log('[engine] 本地引擎包安装失败：' + String((r && r.err) || '未知'));
            }
          } catch (e) {
            log('[engine] 本地引擎包安装异常：' + ((e && e.message) || String(e)));
            sendBoot({ stage: 'engine-missing', pct: 0, text: '本地引擎包安装失败', detail: (e && e.message) || String(e) });
          } finally {
            setDownloading(false);
          }
        })();
        return false;
      }
      sendBoot({
        stage: 'engine-missing', pct: 0,
        text: '未检测到 DSH 引擎',
        detail: eng.text + ' · 首次启动需要引擎包（安装器同目录的 引擎-*.tar.gz 会自动装载）'
      });
      return false;
    }
    const plans = [];
    // 2026-11-14 实测（同条件：真 DSH_HOME + 3099 端口，各两次）：pnpm 脚本 14.1s / 12.9s，内置入口 20.6s / 20.3s。
    //   结论：本机 pnpm 反而更快 —— 内置入口要先过 @deepseek-ai/dsh-app-boot 的整棵扫描才起服务。
    //   ⛔ 别再凭"跳过三层转译就一定更快"把顺序调回去；要改先按上面方式各测两次。
    // 2026-11-21 安装版：机器上没有 pnpm，走 pnpm 计划只会白等 90 秒 ⇒ 直接走内置入口。
    // fork 模式下只有一条路：不拿 bundled 的 pnpm 兜底，否则界面跑的是另一个引擎而用户不知道
    const L0 = engineLaunch();
    if (L0.variant === 'fork') {
      plans.push({ label: 'fork 引擎', detail: '自定义引擎 · ' + L0.dir, spawn: spawnServerDirect, budget: 120 });
    } else if (PACKAGED && fs.existsSync(cliBuiltNow())) {
      plans.push({ label: '内置入口', detail: 'CLI 构建产物（安装版首选）', spawn: spawnServerDirect, budget: 60 });
    } else {
      plans.push({ label: 'pnpm 脚本', detail: 'pnpm dsh web（tsx 转译）', spawn: spawnServerPnpm, budget: 90 });
      if (fs.existsSync(cliBuiltNow())) {
        plans.push({ label: '内置入口', detail: 'CLI 构建产物（pnpm 不可用时兜底）', spawn: spawnServerDirect, budget: 45 });
      }
    }

    for (let i = 0; i < plans.length; i++) {
      const plan = plans[i];
      sendBoot({ stage: 'spawn', pct: 12, text: '正在启动 Harness 引擎…', detail: plan.detail });
      setServerProc(plan.spawn());
      const proc = getServerProc();
      const t0 = Date.now();
      log('[boot] 引擎已拉起 pid=' + (proc.pid || '?'));
      let waitLogAt = 0;
      while ((Date.now() - t0) < plan.budget * 1000) {
        await sleep(300);   // 300ms 轮询：引擎就绪后最多 0.3s 就能进入下一步（原来 1s）
        // 2026-11-24 · 冷启动可观测性：每 5s 留一行，区分「引擎还没 listen」与「主进程被同步任务堵住没跑到 probe」
        const waited = Date.now() - t0;
        if (waited - waitLogAt >= 5000) {
          waitLogAt = waited;
          log('[boot] 等待引擎 ' + (waited / 1000).toFixed(1) + 's（pid 存活=' + (proc.exitCode === null) + '）');
        }
        if (await probe()) {
          const secs = ((Date.now() - t0) / 1000).toFixed(1);
          log('engine ready in ' + secs + 's via ' + plan.label);
          sendBoot({ stage: 'ready', pct: 92, text: '引擎已就绪，正在加载界面…', detail: plan.label + ' · ' + secs + 's' });
          resetBootFail();
          markEngineGood();
          // 引擎就绪后异步巡检一次缓存体积（8s 后跑，不跟启动抢 IO、不自动删）
          if (!cacheHintScheduled) {
            cacheHintScheduled = true;
            setTimeout(function () { maybeHintCacheSize(); }, 8000);
          }
          // 面板会话自愈：等引擎把会话存储落盘后 2s 再扫，避免刚建就判定不存在
          setTimeout(function () { autoMaint.healSessionBindings(); }, 2000);
          return true;
        }
        if (proc.exitCode !== null) {
          log(plan.label + ' exited early (code=' + proc.exitCode + ')');
          sendBoot({ stage: 'spawn', pct: 14, text: '该启动方式未成功，正在尝试兜底…', detail: plan.label + ' 退出（code ' + proc.exitCode + '）' });
          break;
        }
        const el = (Date.now() - t0) / 1000;
        const pct = Math.min(88, 14 + Math.round((el / plan.budget) * 74));
        sendBoot({ stage: 'wait', pct: pct, text: '引擎启动中…', detail: plan.detail + ' · ' + el.toFixed(0) + 's' });
      }
      killServer();
    }
    sendBoot({ stage: 'error', pct: 100, text: '引擎启动失败', detail: '可点「重试」，或查看 server.log' });
    try {
      const n = bumpBootFail()
      log('[engine] start failed, consecutive=' + n)
      // 连续两次起不来：自动回退到上一次“正常点”配置，再让用户点重试。
      if (n >= 2) {
        const tool = path.join(__dirname, '..', '工具', 'engine-snapshot.mjs')
        if (fs.existsSync(tool)) {
          log('[engine] 连续失败 ⇒ 自动回退引擎配置正常点')
          getTopbarSvc().topbarRunAsync(tool, ['--restore', '--yes'], 120000).then(function (r) {
            log('[engine] 自动回退' + (r && r.ok ? '完成' : '失败: ' + String((r && r.out) || '').slice(0, 160)))
          })
          resetBootFail()
        }
      }
    } catch (e) { log('[engine] boot-fail 计数异常: ' + String((e && e.message) || e)) }
    return false
  }

  function killServer() {
    if (getServerProc()) {
      try {
        spawnSync('taskkill', ['/pid', String(getServerProc().pid), '/T', '/F'], { windowsHide: true });
      } catch (e) { warnOnce("main", e) }
      setServerProc(null);
    }
  }

  // main.js 段外只读一次（首启「装完直接起」那条路要显示当前进度）
  function getLastBoot() { return lastBoot; }

  return {
    sendBoot: sendBoot,
    startServer: startServer,
    killServer: killServer,
    resolveNodeExe: resolveNodeExe,
    // 2026-12-02（审查包 P1-1）：必须是 getter，不能是值拷贝。
    //   startServer() 探到端口已有引擎时才会把它翻成 true；按值返回的话，
    //   main.js 在加载那一刻就拿到了 false 并一直用下去 ——
    //   外部引擎复用永远走不到 /chat（白屏），timer-tick 也以为"这是自家引擎"。
    get engineIsForeign() { return engineIsForeign; },
    serverSpawnEnv: serverSpawnEnv,
    getLastBoot: getLastBoot
  };
};