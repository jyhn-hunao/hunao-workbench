// git-ignore.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 37）
//
// 列目录时问一句 git：这批条目里哪些被 .gitignore 忽略（文件面板据此降噪）。
//
// 四个「为什么」都在原注释里，别删：
//   · 放主进程 —— 只有这里能起子进程；渲染层拿不到规则本身；
//   · 一次问一批 —— `check-ignore --stdin -z` 一次问完（约 40ms），逐个起 git 会卡；
//   · 目录带尾斜杠 —— 规则常写成 `node_modules/`（只匹配目录），不带斜杠问会漏；
//   · 退出码 0/1/128 一视同仁 —— 有命中 / 一个没命中 / 不在仓库，都只按 stdout 取结果。
//
// ⚠ base 不在仓库 / 没装 git ⇒ 返回空集合（原样全显示），不能抛：
//   文件面板为了一条 .gitignore 规则打不开目录，比误显示严重得多。
// ⚠ 6 秒硬超时 + 双向兜底（error / close 都可能先到），resolve 只能走一次。

module.exports = function register(ctx) {
  const spawn = ctx.spawn;
  const warnOnce = ctx.warnOnce;

  // ---- 列目录时问 git：这些条目里哪些是「被 .gitignore 忽略」的（降噪用）----
  //   为什么要放主进程：只有这里能起子进程读 .gitignore 规则；渲染层拿不到规则本身。
  //   口径：base 不在 git 仓库里 / 本机没装 git ⇒ 一律当"没有忽略项"（原样全显示，行为不变）。
  //   为什么一次问一批：一屏几十个条目逐个起 git 会卡；`check-ignore --stdin -z` 一次问完（约 40ms）。
  //   为什么目录要带尾斜杠：规则常写成 `node_modules/`（只匹配目录），不带斜杠问会漏。
  //   退出码说明：0 = 有命中、1 = 一个都没命中（正常）、128 = 不在仓库里 —— 都只按 stdout 取结果。
  function gitIgnoredNames(base, names) {
    return new Promise((resolve) => {
      const empty = () => new Set();
      if (!names || !names.length) return resolve(empty());
      let cp = null, out = '', settled = false, timer = null;
      const done = () => {
        if (settled) return;
        settled = true;
        try { clearTimeout(timer); } catch (e) { warnOnce("main", e) }
        const set = new Set();
        // -z 输出是 NUL 分隔的裸路径（不带引号转义），目录会带尾斜杠 ⇒ 去掉斜杠还原成条目名
        String(out).split('\u0000').forEach((s) => {
          const n = s.replace(/[\\/]+$/, '');
          if (n) set.add(n);
        });
        resolve(set);
      };
      try {
        cp = spawn('git', ['-C', base, 'check-ignore', '--stdin', '-z'], { windowsHide: true });
      } catch (e) { return resolve(empty()); }
      timer = setTimeout(() => { try { cp.kill(); } catch (e) { warnOnce("main", e) } done(); }, 6000);
      cp.on('error', () => { out = ''; done(); });          // 没装 git ⇒ 全放行
      cp.stdout.on('data', (d) => { out += String(d); });
      cp.on('close', () => done());
      try {
        cp.stdin.on('error', () => { /* stdin 提前关闭不算错 */ });
        cp.stdin.end(names.join('\u0000') + '\u0000');
      } catch (e) { done(); }
    });
  }

  return { gitIgnoredNames: gitIgnoredNames };
};