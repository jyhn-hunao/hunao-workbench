// bili-account.js —— B站小号登录态同步（2026-12-03 从 main.js 搬出，M2 解耦）
//
// 她在生活场景的网页（panel bv-web，分区 persist:embed-bv-web）登录小号后，
// 壳把 cookie 抓出来存到 data\bili-account.json，供 工具\bilibili-ops.mjs 与 B站适配器使用。
// 只写盘、不打印 cookie；没 SESSDATA 就不动。
//
// 字段（2026-12-03 补齐）：SESSDATA / bili_jct / buvid3 / buvid4 / DedeUserID /
//   DedeUserID__ckMd5 / _uuid / b_nut —— 只带 4 个字段时，WBI 与搜索类接口容易
//   把请求当成「新设备」判未登录（code=-101 那次掉登录的嫌疑之一）。
//
// ⚠ 依赖一律经参数传入（fs / path / log / warnOnce），⛔ 不 require('../main')（会循环）。
// ⚠ Electron 的 session 只在主进程可用，这里按需 require('electron')。
// ⚠ 定时器不在这里清：壳退出时进程结束自然收掉；重复 schedule 只留一个。

module.exports = function createBiliAccount(deps) {
  const fs = deps.fs;
  const path = deps.path;
  const log = deps.log;
  const warnOnce = deps.warnOnce;
  const FILE = deps.file;
  const PARTITION = deps.partition;
  let timer = null;

  // 1. 从 webview 分区抓 cookie：缺 SESSDATA 视为没登录，不覆盖旧文件
  function sync(reason) {
    // 0. 总开关在 控制台 / 记忆 → 自动维护 → B站小号登录态同步；关掉后连启动那一次也不抓
    try { if (typeof deps.enabled === 'function' && !deps.enabled()) return; }
    catch (e) { warnOnce('bili-gate', e); }
    try {
      const ses = require('electron').session.fromPartition(PARTITION);
      ses.cookies.get({ domain: '.bilibili.com' }).then(function (list) {
        const map = {};
        for (const c of (list || [])) map[c.name] = c.value;
        if (!map.SESSDATA) { log('[bili] 分区里还没有 SESSDATA（' + (reason || '') + '），先在小号登录'); return; }
        const acc = {
          sessdata: String(map.SESSDATA || ''),
          biliJct: String(map.bili_jct || ''),
          buvid3: String(map.buvid3 || ''),
          buvid4: String(map.buvid4 || ''),
          dedeUserID: String(map.DedeUserID || ''),
          dedeUserIDCkMd5: String(map.DedeUserID__ckMd5 || ''),
          uuid: String(map._uuid || ''),
          bNut: String(map.b_nut || ''),
          at: Date.now()
        };
        // 2. 没变就不写盘（含 buvid4：只换设备指纹也算变，得跟上）
        let old = null;
        try { old = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { old = null; }
        if (old && old.sessdata === acc.sessdata && old.biliJct === acc.biliJct
            && old.dedeUserID === acc.dedeUserID && String(old.buvid4 || '') === acc.buvid4) return;
        // 3. 落盘：只写账号字段，日志只记 mid，不打印 cookie
        fs.mkdirSync(path.dirname(FILE), { recursive: true });
        fs.writeFileSync(FILE, JSON.stringify(acc, null, 2) + '\n', 'utf8');
        log('[bili] 小号账号已同步（mid ' + (acc.dedeUserID || '?') + '，来源 ' + (reason || '') + '）');
      }).catch(function (e) { warnOnce('bili-sync', e); });
    } catch (e) { warnOnce('bili-sync', e); }
  }

  // 4. 定时同步：10 分钟一拍；重复调用只留一个定时器
  function schedule() {
    if (timer) return;
    timer = setInterval(function () { sync('定时'); }, 10 * 60 * 1000);
  }

  return { sync: sync, schedule: schedule, FILE: FILE };
};
