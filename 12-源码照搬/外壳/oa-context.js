// oa-context.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 30）
//
// 和 ipc/OA.js 的分工：那边是 37 个 IPC 通道（界面点一下走一条），这边是**给 AI 用的 OA 材料**：
//   · oaUrls()            云控台 config.json urls 里那几张网址（管理后台 / 教师端 / 家长端 / 官网 / APK）；
//   · webCheck(urls)      逐条探活（keepAlive Agent 复用连接，别每条都新建）；
//   · collectOaContext()  把 OA 状态、项目、备份、最近动作收成一份上下文；
//   · buildOaSystem(c)    把上面那份拼成系统提示（她开口前先知道这家公司什么情况）。
//
// ⚠ 采集缓存必须能作废：切公司 / 切场景后旧数据一律不许复用（见 ipc/OA.js 的 invalidate 回传）。
// ⚠ 这里只读 oaStore / getOaState()，不写：OA 的落盘入口在 ipc/OA.js 与 oa-store。

module.exports = function register(ctx) {
  const fs = ctx.fs;
  const path = ctx.path;
  const log = ctx.log;
  const warnOnce = ctx.warnOnce;
  const http = ctx.http;
  const oaStore = ctx.oaStore;
  const getOaState = ctx.getOaState;
  const readJsonSafe = ctx.readJsonSafe;
  const scenarioMeta = ctx.scenarioMeta;
  // ---- OA 相关网址（管理后台/教师端/家长端/官网/APK，来自云控台 config.json urls）----
  function oaUrls() {
    const m = scenarioMeta();
    // ① 场景 meta.urls 优先：多公司模板下，每家公司自带网址清单（含备用/附加链接）
    if (Array.isArray(m.urls) && m.urls.length) {
      return m.urls.filter(u => u && u.url).map(u => {
        const it = { name: u.name || u.url, url: u.url };
        if (u.backup) it.backup = u.backup;
        if (Array.isArray(u.links) && u.links.length) it.links = u.links;
        return it;
      });
    }
    // ② 缺省：<客户>默认清单（可被 oa.db 的 oa.url.* 覆盖）
    const def = [
      { name: '管理后台', url: 'http://example.com:8083' },
      { name: '教师端', url: 'http://example.com:8081' },
      { name: '家长端', url: 'http://example.com:8082' },
      // ★ 2026-09-28 新增教务端；★ 2026-09-29 用户要求标题去掉「·手机版」后缀 —— 就叫「教务端」（地址仍是 /m/ 手机版 H5）
      { name: '教务端', url: 'http://example.com:8083/m/' },
      {
        name: '<客户>官网', url: 'http://example.com:8084',
        links: [
          { label: '备用1', url: 'http://example.com:8081/site/' },
          { label: '备用2', url: 'http://example.com:8082/site/' },
          { label: '备用3', url: 'http://example.com:8083/site/' }
        ]
      },
      {
        name: 'APK 下载', url: 'http://example.com:8081/apk/teacher.apk',
        links: [
          { label: '教师端', url: 'http://example.com:8081/apk/teacher.apk' },
          { label: '家长端', url: 'http://example.com:8082/apk/parent.apk' },
          // ★ 2026-09-29 新增教务端 APK（首个教务端包，2026-09-29 上架；官网上也已加教务端入口）
          { label: '教务端', url: 'http://example.com:8083/apk/admin.apk' }
        ]
      }
    ];
    const out = [];
    ['admin', 'teacher', 'parent', 'mobile', 'site', 'apk'].forEach((k, i) => {
      const v = oaStore.getConfig('oa.url.' + k);
      const item = { name: def[i].name, url: v || def[i].url };
      if (def[i].backup) item.backup = def[i].backup;   // 官网备用入口（点卡片走主地址，点备用行走备用）
      if (def[i].links) item.links = def[i].links;      // 附加链接（APK：教师端/家长端 共用一个卡片）
      out.push(item);
    });
    return out;
  }
  // 单 URL HTTP 探测（code + 延迟）
  // ⚠️ 必须只取响应头：APK 等大文件若读正文，每轮探测都会下载整个包（31MB+，15 秒一次 → 每天数百 MB）
  // 策略：优先 HEAD（nginx 支持 → 正文 0 字节）；遇 405/501 再回退 GET 并在收到响应头后立即断开
  // 另：带 DSH-OA-Probe UA（服务器端可据此不写访问日志 → 真实流量更易检测）+ keep-alive 复用连接
  const PROBE_UA = 'DSH-OA-Probe/1.0';
  const probeAgent = new http.Agent({ keepAlive: true, maxSockets: 8, maxFreeSockets: 4 });
  function httpProbe(url, timeoutMs) {
    const timeout = timeoutMs || 6000;
    const once = (method) => new Promise((resolve) => {
      const started = Date.now();
      let done = false;
      const finish = (r) => { if (!done) { done = true; resolve(r); } };
      let req;
      try {
        req = http.request(String(url), {
          method: method,
          timeout: timeout,
          agent: probeAgent,
          headers: { 'User-Agent': PROBE_UA, 'Accept-Encoding': 'identity', 'Connection': 'keep-alive' }
        }, (res) => {
          const code = res.statusCode;
          const ms = Date.now() - started;
          try { res.destroy(); } catch (e) { warnOnce("main", e) }   // 不读正文
          finish({ ok: code >= 200 && code < 500, code: code, ms: ms });
        });
      } catch (ex) {
        finish({ ok: false, code: null, ms: Date.now() - started, err: String((ex && ex.message) || ex) });
        return;
      }
      req.on('error', (ex) => finish({ ok: false, code: null, ms: Date.now() - started, err: String((ex && ex.message) || ex) }));
      req.on('timeout', () => { req.destroy(); finish({ ok: false, code: null, ms: Date.now() - started, err: '超时' }); });
      req.end();
    });
    return once('HEAD').then((r) => ((r.code === 405 || r.code === 501) ? once('GET') : r));
  }
  // 实时监控网址状态（并发探测主地址 + 备用地址 + 附加链接；结果回写 oa.db web_sites，供窗口5与 AI 上下文使用）
  async function webCheck(urls) {
    const list = (urls && urls.length) ? urls : oaUrls();
    const out = await Promise.all(list.map(async (u) => {
      const jobs = [httpProbe(u.url, 6000)];
      if (u.backup) jobs.push(httpProbe(u.backup, 6000));
      (u.links || []).forEach(lk => jobs.push(httpProbe(lk.url, 6000)));
      const rs = await Promise.all(jobs);
      let i = 0;
      const item = Object.assign({ name: u.name, url: u.url }, rs[i++]);
      if (u.backup) {
        const b = rs[i++];
        item.backup = u.backup;
        item.backupOk = b.ok;
        item.backupCode = b.code;
        item.backupMs = b.ms;
        item.backupErr = b.err;
      }
      if (u.links && u.links.length) {
        item.links = u.links.map(lk => {
          const r = rs[i++];
          return Object.assign({}, lk, { ok: r.ok, code: r.code, ms: r.ms, err: r.err });
        });
      }
      return item;
    }));
    oaStore.syncWebSites(out.map(o => ({
      name: o.name, url: o.url,
      status: o.ok ? '正常' : '异常',
      note: (o.ok ? ('HTTP ' + o.code + ' · ' + o.ms + 'ms') : (o.err || '离线'))
        + (o.backup ? ('｜备用 ' + (o.backupOk ? ('HTTP ' + o.backupCode + ' · ' + o.backupMs + 'ms') : (o.backupErr || '离线'))) : '')
        + ((o.links && o.links.length)
          ? ('｜' + o.links.map(lk => lk.label + ' ' + (lk.ok ? ('HTTP ' + lk.code) : (lk.err || '离线'))).join('｜'))
          : '')
    })));
    return out;
  }

  // ================= OA 运维：上下文收集 / 系统提示 / 动作执行 / 终端执行 =================
  // 只读 oa-store（D 盘 data/oa.db），绝不含任何股票数据；接入真实 SSH 后采集器把真实数据写入 oa.db。
  function collectOaContext() {
    const st = oaStore.getStatus();
    const logs = oaStore.getLogs(12);
    const web = oaStore.listWebSites();
    const bks = oaStore.listBackups(5);
    const urls = oaUrls();
    const syncBrief = getOaState().sync && getOaState().sync.ok
      ? getOaState().sync.mappings.map(m => ({ label: m.label, status: m.status, inSync: m.inSync, pushTotal: m.pushTotal, pullTotal: m.pullTotal }))
      : null;
    // 最近一次真实日志抓取（后端 + nginx 各取末尾若干行），供 AI 按需诊断
    const realLogs = {};
    if (getOaState().logs && getOaState().logs.sources) {
      if (getOaState().logs.sources.backend) realLogs.backend = getOaState().logs.sources.backend.slice(-15);
      if (getOaState().logs.sources.nginx) realLogs.nginx = getOaState().logs.sources.nginx.slice(-15);
      if (getOaState().logs.sources['nginx-error'] && getOaState().logs.sources['nginx-error'].length) realLogs['nginx-error'] = getOaState().logs.sources['nginx-error'].slice(-15);
      if (getOaState().logs.sources.mysql && getOaState().logs.sources.mysql.length) realLogs.mysql = getOaState().logs.sources.mysql.slice(-15);
    }
    return {
      connected: oaStore.sshConnected(),
      host: oaStore.getConfig('ssh.host'),
      user: oaStore.getConfig('ssh.user'),
      port: oaStore.getConfig('ssh.port'),
      backupStrategy: oaStore.getConfig('backup.strategy'),
      status: st,
      logs: logs,
      web: web,
      backups: bks,
      urls: urls,
      sync: syncBrief,
      realLogs: realLogs
    };
  }

  // <客户>教务 OA 项目内置信息（与项目 README/云控台一致；作为助手对项目的固有认知）
  function oaProjectBrief() {
    const localRoot = oaStore.getConfig('oa.path.local') || '<资料库>';
    const code = oaStore.getConfig('oa.path.code') || '/opt/langchen_oa';
    const www = oaStore.getConfig('oa.path.www') || '/var/www';
    return [
      '【项目】<客户>教务内部管理系统（<客户>教育 OA）',
      '- 端：Web 管理后台（Vue3 + Element Plus + Vite + Pinia）；教师移动端 App（uni-app）；家长移动端 App（uni-app）',
      '- 后端：Node.js + Express + JWT；数据库 MySQL 8.0；部署 Nginx 反向代理 + HTTPS + pm2（应用名 langchen-oa，端口 3000）',
      '- 角色权限硬隔离：超级管理员 / 教务专员 / 授课教师',
      '- 功能边界：教务管理与教学管理；不含财务/报销/人事/采购/收费/家长端功能',
      '- 账号由后台手动创建，禁止自助注册',
      '- 本地代码：' + localRoot + '；云端代码：' + code + '；站点目录：' + www + '（admin/teacher/parent 三个站点）',
      '- 同步映射（本地 ↔ 云端）：后端 ' + localRoot + '\\backend ↔ ' + code + '/backend；管理后台 ' + localRoot + '\\web\\dist ↔ ' + www + '/admin；教师端/家长端 H5 构建产物 ↔ ' + www + '/teacher|parent（与云控台 push/pull 增量同步一致，排除 node_modules/.git/dist/.env/*.log）',
      '- 运维：pm2 管理后端进程（重启/日志），nginx 管理三个站点，MySQL 8.0 数据库备份'
    ].join('\n');
  }

  // OA 助手系统提示（像普通对话一样自由；项目背景仅供参考，不设束缚性规则）
  function buildOaSystem(c) {
    const L = [];
    L.push('你是用户「<客户>教务内部管理系统」（<客户>教育 OA）项目的专职维护与更新助手。本项目是你在本对话中的长期职责：帮用户维护、排查、修改、同步这个项目的代码、数据与部署。项目源码在本机 ' + (oaStore.getConfig('oa.path.local') || '<资料库>') + '（全部在 D/E 盘，绝不碰 C 盘）。');
    L.push('你可以像普通对话一样自由聊天、帮忙分析问题、给出建议、协助改代码，不必拘泥于运维话术。');
    L.push('下面是该项目（<客户>教育 OA）的背景信息与当前状态，回答项目相关问题时可作参考。');
    L.push('');
    L.push(oaProjectBrief());
    L.push('');
    // 项目主上下文（oa-context.md）：自动注入，助手直接掌握项目全貌，无需临时翻文件
    try {
      const ctxPath = path.join(__dirname, 'scenarios', 'oa-context.md');
      if (fs.existsSync(ctxPath)) {
        const ctx = fs.readFileSync(ctxPath, 'utf8').trim();
        if (ctx) {
          L.push('【项目速查（自动注入）】');
          L.push(ctx);
          L.push('');
        }
      }
    } catch (e) { warnOnce("main", e) }
    if (c.connected) {
      L.push('【连接状态】已接入真实服务器 ' + (c.host || '') + (c.user ? '（' + c.user + '@' + (c.host || '') + '）' : ''));
    } else {
      L.push('【连接状态】尚未接入真实服务器，当前为演示数据；回答时如实说明，并可给出接入真实数据后应执行的检查步骤。');
    }
    const st = c.status;
    if (st) {
      L.push('【服务器】' + (st.host || '未知') + ' · ' + (st.os || '') + ' · 运行 ' + (st.uptime || '') +
        ' · CPU ' + (st.cpu != null ? st.cpu + '%' : '--') + ' / 内存 ' + (st.mem != null ? st.mem + '%' : '--') +
        ' / 磁盘 ' + (st.disk != null ? st.disk + '%' : '--'));
      if (Array.isArray(st.services) && st.services.length) {
        L.push('【服务状态】' + st.services.map(s =>
          s.name + ' ' + (s.ok ? '✓' : '✗') + (s.state ? '(' + s.state + ')' : '')).join('；'));
      }
    }
    if (Array.isArray(c.urls) && c.urls.length) {
      L.push('【相关网址】' + c.urls.map(u => u.name + ' ' + u.url).join('；'));
    }
    if (Array.isArray(c.web) && c.web.length) {
      L.push('【网页状态(实时探测)】' + c.web.map(w => w.name + ' ' + w.url + ' [' + w.status + (w.note ? ' ' + w.note : '') + ']').join('；'));
    }
    if (Array.isArray(c.logs) && c.logs.length) {
      L.push('【最近操作日志(最近 ' + c.logs.length + ' 条)】');
      c.logs.slice(0, 10).forEach(l => L.push('- ' + (l.ts || '').slice(5, 16) + ' [' + l.level + '] ' + l.msg));
    }
    if (c.realLogs && (c.realLogs.backend || c.realLogs.nginx || c.realLogs['nginx-error'] || c.realLogs.mysql)) {
      L.push('【真实日志(最近一次抓取的末尾片段)】');
      if (c.realLogs.backend && c.realLogs.backend.length) {
        L.push('— 后端(pm2 langchen-oa)：');
        c.realLogs.backend.slice(-12).forEach(x => L.push('  ' + x));
      }
      if (c.realLogs['nginx-error'] && c.realLogs['nginx-error'].length) {
        L.push('— Nginx 错误：');
        c.realLogs['nginx-error'].slice(-8).forEach(x => L.push('  ' + x));
      }
      if (c.realLogs.nginx && c.realLogs.nginx.length) {
        L.push('— Nginx 访问(最近 ' + Math.min(8, c.realLogs.nginx.length) + ' 条)：');
        c.realLogs.nginx.slice(-8).forEach(x => L.push('  ' + x));
      }
      if (c.realLogs.mysql && c.realLogs.mysql.length) {
        L.push('— MySQL：');
        c.realLogs.mysql.slice(-8).forEach(x => L.push('  ' + x));
      }
      L.push('（日志由窗口4实时抓取缓存；如需更完整日志，可让用户在窗口2执行 tail/pm2 logs 查看）');
    }
    if (Array.isArray(c.sync) && c.sync.length) {
      L.push('【本地↔云端同步(最近一次比对)】' + c.sync.map(s =>
        s.label + ' ' + (s.inSync ? '已同步' : ('待同步 推送' + (s.pushTotal || 0) + '/拉取' + (s.pullTotal || 0)))).join('；'));
    }
    if (Array.isArray(c.backups) && c.backups.length) {
      L.push('【数据库备份】最近：' + c.backups.slice(0, 3).map(b => b.name + ' ' + (b.size || '')).join('、') +
        (c.backupStrategy ? '；策略：' + c.backupStrategy : ''));
    }
    L.push('');
    L.push('回答时自然、直接、友好，用简体中文；涉及项目实时数据时以上面给出的信息为准，不确定就如实说明不确定，不要编造。');
    L.push('');
    L.push('如果你需要修改项目代码或执行本地↔云端同步，可以用下面的工具语法，系统会自动执行并在对话里展示结果（写入与同步前会请用户确认）：');
    L.push('- 读取文件：[工具 read:backend/src/xxx.js]');
    L.push('- 修改文件：[工具 write:backend/src/xxx.js] 后紧跟一个代码块 ```js 完整新内容 ```（每次一个文件，输出完整内容）');
    L.push('- 同步：[工具 sync:push:backend] / [工具 sync:pull:backend]');
    L.push('只允许 backend/ 与 web/ 下的源码文件，禁止 .env；写入前系统会自动备份原文件到 D 盘 data/oa-code-backups/。');
    return L.join('\n');
  }

  // main.js 段外引用：通道层（oa:urls / oa:web:check）与 OA 会话首轮注入都要用
  return {
    oaUrls: oaUrls,
    webCheck: webCheck,
    collectOaContext: collectOaContext,
    oaProjectBrief: oaProjectBrief,
    buildOaSystem: buildOaSystem
  };
};