// ipc/git.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 10）
//
// 程序开发场景的 Git 面板：分支 / 工作区变更 / 最近提交 / diff / 切换 / fetch推拉 / 冲突处理 / 变更单。
// 搬出的 19 个通道（通道名保持 kun: 前缀不变，渲染层不用改）：
//   git:panel / diff / diff2 / switch / fetch / push / pull
//   git:conflict:take / mark / detail / resolve / continue / abort
//   git:show / checkout / commit / log / lists-get / lists-set
//
// 为什么放主进程：渲染层没有 Node、也不该自己拼 shell。这里一律 execFile('git', [...])，不经 shell。
// 只读为主：不自动 add / commit / push —— 提交仍由会话按项目的 doc\提交准则.md 走。
//
// ⚠ 本段只依赖 fs / path / os / crypto / execFile / log / warnOnce / SHELL_DATA_DIR，无窗口与启动期状态。
//   crypto 必须在本模块自己 require：main.js 里那份是模块作用域，搬出来以后裸写 crypto 会落到
//   Node 的全局 WebCrypto（只有 subtle/randomUUID，没有 createHash）⇒ 双击看改动直接
//   TypeError: crypto.createHash is not a function（2026-12-04 宿上报的就是这个）。

const os = require('os');
const crypto = require('crypto');

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const fs = ctx.fs;
  const path = ctx.path;
  const execFile = ctx.execFile;
  const log = ctx.log;
  const warnOnce = ctx.warnOnce;
  const SHELL_DATA_DIR = ctx.SHELL_DATA_DIR;

  // ---- git 走 worker 线程（2026-12-04）----
  //   Windows 的 CreateProcessW 是同步调用，跑在发起线程的事件循环里；本机实测一次 spawn git 50~70ms。
  //   kun:git:panel 原来一次并发 9 个 ⇒ 主线程同步阻塞 494/631/516/643ms（server.log 实测），
  //   而 Git 面板 2s 一拍、20s 一次全量 ⇒ 主进程周期性被堵死，期间全 app 每个按钮的 IPC 都在排队。
  //   把「创建进程」挪进 worker 线程后主线程零阻塞；只读通道走这条，写操作（commit/push）仍走 execFile
  //   —— 那些是用户点一下触发的一次性动作，不在轮询里。
  const { Worker } = require('worker_threads');
  let gitWorker = null;
  let gitWorkerBroken = false;   // 打包后从 asar 起 worker 可能失败 ⇒ 记下来，直接走回退，不反复重试
  let gitSeq = 0;
  const gitPending = Object.create(null);

  function gitWorkerUp() {
    if (gitWorker) return gitWorker;
    if (gitWorkerBroken) return null;
    try {
      gitWorker = new Worker(path.join(__dirname, '..', 'git-worker.js'));
    } catch (e) {
      log('[git] worker 起不来，回退主线程 execFile（会阻塞，但功能不丢）：' + ((e && e.message) || e));
      gitWorker = null;
      gitWorkerBroken = true;
      return null;
    }
    gitWorker.unref();   // 不阻止进程退出
    gitWorker.on('message', function (m) {
      const done = gitPending[m.id];
      if (!done) return;
      delete gitPending[m.id];
      done(m);
    });
    gitWorker.on('error', function (e) {
      log('[git] worker 出错：' + ((e && e.message) || e));
      Object.keys(gitPending).forEach(function (k) {
        gitPending[k]({ ok: false, out: '', err: 'git worker 出错' });
        delete gitPending[k];
      });
      gitWorker = null;
      gitWorkerBroken = true;
    });
    gitWorker.on('exit', function () { gitWorker = null; });
    return gitWorker;
  }

  function runInGitWorker(dir, args, timeout) {
    return new Promise(function (resolve) {
      const w = gitWorkerUp();
      if (!w) {
        // 回退路径：打包环境 worker 加载不了时的老做法（主线程阻塞，但结果一致）
        execFile('git', ['-c', 'core.quotepath=false', '--no-optional-locks', '-C', dir].concat(args),
          { windowsHide: true, maxBuffer: 8 << 20, timeout: timeout || 20000 },
          function (err, stdout, stderr) {
            resolve({ ok: !err, out: String(stdout || ''), err: String(stderr || (err && err.message) || '') });
          });
        return;
      }
      const id = (gitSeq += 1);
      gitPending[id] = function (m) {
        resolve({ ok: m.ok, out: String(m.out || ''), err: String(m.err || '') });
      };
      try {
        w.postMessage({ id: id, dir: dir, args: args, timeout: timeout || 20000 });
      } catch (e) {
        delete gitPending[id];
        resolve({ ok: false, out: '', err: '发给 git worker 失败：' + ((e && e.message) || e) });
      }
    });
  }

  // ---- git 面板（程序开发场景，只读）：分支 / 工作区变更 / 最近提交 ----
  //   为什么放主进程：渲染层没有 Node、也不该自己拼 shell。这里一律 execFile('git', [...])，不经 shell。
  //   只读：不 add / commit / push —— 提交仍由会话按项目的 doc\提交准则.md 走。
  //   缺这段 = 主进程是旧的 ⇒ 面板显示「重启一次工作台」，不会白屏。
  ipcMain.handle('kun:git:panel', async (_e, repo) => {
    const dir = String(repo || '').trim();
    if (!dir) return { ok: false, err: '面板没配仓库路径（场景 json 的 meta.repo）' };
    if (!fs.existsSync(dir)) return { ok: false, err: '仓库目录不存在：' + dir };
    const run = (args) => runInGitWorker(dir, args, 20000);
    // 并发 4 个（原来 9 个）：
    //   ① status 带 -b 一条同时给出分支头 + 变更清单（原来拆成两条 status，纯重复）
    //   ② for-each-ref 一条同时给本地与远程（原来拆成 refs/heads、refs/remotes 两条）
    //   ③ .git 目录用 fs 推断，不再 spawn rev-parse --git-dir
    //   ④ 冲突清单只在 MERGE_HEAD 存在时才读，不再每拍都跑 ls-files -u
    //   rev-parse --abbrev-ref HEAD 也省了：status -b 的分支名就是它。
    const [head, log, stat, refs] = await Promise.all([
      // 2026-11-19 用户报「未跟踪里冒出两个目录行、看不到具体文件」：git 默认 -unormal 会把整个
      // 未跟踪目录折叠成一行 "?? dir/"（面板只能画成 · 徽标的目录行，也没法单独勾选提交）。
      // 这里加 --untracked-files=all 展开到具体文件，与合并预检（下方 status -z -uall）口径一致。
      run(['status', '--porcelain=v1', '--ignored=no', '--untracked-files=all', '-b']),
      run(['log', '-60', '--date=format:%m-%d %H:%M', '--pretty=%H|%h|%an|%ad|%p|%s']),
      run(['diff', '--shortstat']),
      run(['for-each-ref', '--sort=-committerdate', '--format=%(refname)|%(refname:short)|%(upstream:short)|%(upstream:track)|%(committerdate:relative)|%(subject)', 'refs/heads', 'refs/remotes'])
    ]);
    if (!head.ok) {
      const msg = String(head.err || '').trim();
      return { ok: false, err: /not a git repository/i.test(msg) ? '不是 git 仓库：' + dir : (msg || 'git 调用失败（本机装了 git 吗？）') };
    }
    // 1) 首行形如：## main...origin/main [ahead 2, behind 1]（status 带 -b，分支头与变更在同一份输出里）
    const stLines = String(head.out).split(/\r?\n/).filter(Boolean);
    const first = stLines[0] || '';
    const branch = (first.match(/^## ([^.\s]+)/) || [null, ''])[1];
    const upstream = (first.match(/\.\.\.([^\s\[]+)/) || [null, ''])[1];
    const ahead = Number((first.match(/ahead (\d+)/) || [null, 0])[1]);
    const behind = Number((first.match(/behind (\d+)/) || [null, 0])[1]);
    // 2) 变更清单：XY 路径（最多 60 条，面板不再往下拉）
    //    X = 暂存区、Y = 工作区，两位原样交给面板 —— 面板靠它分「已暂存 / 未暂存」；
    //    trim 掉会把 " M" 和 "M " 抹成一样，就分不出暂存没暂存了（显示时面板自己归一成一位）。
    //    2026-11-13 用户要求：被 .gitignore 忽略的目录与文件不在面板上出现。
    //      上面已加 --ignored=no（git 正常不会吐 `!!`）；这里再兜一道 —— 万一本机 git 版本或配置
    //      把 ignored 条目带回来，也不让它进清单（`.dsh/`、`引擎/`、`node_modules/` 这类一屏全是噪音）。
    const items = stLines.filter((l) => !l.startsWith('## '))
      .filter((l) => !l.startsWith('!!'))
      .slice(0, 60)
      .map((l) => ({ code: l.slice(0, 2) || '?', path: l.slice(3) }));
    // 3) 最近 8 条提交：hash|date|subject
    const commits = String(log.out).split(/\r?\n/).filter(Boolean).map((l) => {
      const p = l.split('|');
      return { full: p[0], hash: p[1], author: p[2], date: p[3], parents: p[4] || '', subject: p.slice(5).join('|') };
    });
    // 4) 分支：一条 for-each-ref 同时给本地与远程（按 refname 前缀分），不再拆两条 spawn
    const track = (t) => ({ ahead: Number((String(t).match(/ahead (\d+)/) || [null, 0])[1]), behind: Number((String(t).match(/behind (\d+)/) || [null, 0])[1]) });
    const local = [];
    const remote = [];
    String(refs.out).split(/\r?\n/).filter(Boolean).forEach(function (l) {
      const p = l.split('|');
      const full = p[0] || '';
      if (full.indexOf('refs/heads/') === 0) {
        const t = track(p[3] || '');
        local.push({ name: p[1], upstream: p[2] || '', ahead: t.ahead, behind: t.behind, when: p[4] || '', subject: p.slice(5).join('|') });
      } else if (full.indexOf('refs/remotes/') === 0) {
        const n = p[1] || '';
        // origin/HEAD 是符号引用，不是真分支，别画进列表
        if (n.indexOf('/') > 0 && !/\/HEAD$/.test(n)) remote.push({ name: n, when: p[4] || '', subject: p.slice(5).join('|') });
      }
    });
    const current = branch;
    // 5) 合并没收尾？（MERGE_HEAD 在 = 上次 merge 留了冲突）：面板要靠它常驻一条「解决冲突」入口，
    //    否则冲突现场只能靠命令行收，宿主说「让我通过工具先解决冲突再合并」就落不了地。
    //    .git 目录用 fs 推断，不再 spawn rev-parse --git-dir（worktree/submodule 的 .git 是文件，内容写 gitdir:）。
    let gd = path.join(dir, '.git');
    try {
      if (fs.statSync(gd).isFile()) {
        const gm = String(fs.readFileSync(gd, 'utf8')).match(/gitdir:\s*(.+)/i);
        if (gm) gd = path.resolve(dir, gm[1].trim());
      }
    } catch (e) { /* 可静默：没有 .git 就按 git 自己报的「不是仓库」走，下面 head.ok 已经兜了 */ }
    const mergeHead = fs.existsSync(path.join(gd, 'MERGE_HEAD'));
    const mergeFiles = [];
    // 冲突清单只在真在合并中才读：平时每拍都跑一次 ls-files -u 纯属白花一次 spawn
    if (mergeHead) {
      const un = await run(['ls-files', '-u', '-z']);
      splitZ(un.out).forEach((rec) => {
        const tab = rec.indexOf('\t');
        if (tab < 0) return;
        const p = rec.slice(tab + 1);
        if (p && !mergeFiles.some((x) => x.path === p)) mergeFiles.push({ path: p, code: '' });
      });
    }
    const codeMap = {};
    items.forEach((c) => { codeMap[c.path] = c.code; });
    mergeFiles.forEach((f) => { f.code = codeMap[f.path] || 'UU'; });
    // 合并冲突有两种现场：① MERGE_HEAD 在（合并本身没提交）；② 合并已提交、--autostash 恢复本地改动时撞车
    //   （没有 MERGE_HEAD，但 stash 顶部是 autostash）。第二种以前会被当成「工作区干净」，冲突看不见。
    let autostash = mergeHead ? fs.existsSync(path.join(gd, 'MERGE_AUTOSTASH')) : false;
    // 第二种现场没有 MERGE_HEAD、冲突也可能已经全部标记解决，但 stash 顶部还压着 autostash ——
    //   必须继续算「未收尾」，否则卡片一消失，「完成」没得点，autostash 永远留在 stash 里。
    if (!mergeHead) {
      const hasStash = fs.existsSync(path.join(gd, 'refs', 'stash')) || fs.existsSync(path.join(gd, 'logs', 'refs', 'stash'));
      if (hasStash) {
        const sl = await run(['stash', 'list']);
        const first = String(sl.out || '').split(/\r?\n/).filter(Boolean)[0] || '';
        autostash = first.replace(/^stash@\{\d+\}:\s*/, '').trim() === 'autostash';
      }
    }
    const kind = mergeHead ? 'merge' : (autostash ? 'local' : (mergeFiles.length ? 'unmerged' : ''));
    const active = mergeHead || mergeFiles.length > 0 || autostash;
    return {
      ok: true, repo: dir, branch, upstream, ahead, behind, current, branches: { local, remote },
      changes: items, commits, diffStat: String(stat.out || '').trim(),
      merge: { active, kind, files: mergeFiles, autostash }
    };
  });

  // ---- git 单文件 diff（审查用）：把 未暂存 + 已暂存 两段差异写成临时文本，交给预览面板打开 ----
  //   为什么落地成文件：预览面板是按"路径"取内容的，写一份临时 .txt 最省事，也不改仓库任何东西。
  ipcMain.handle('kun:git:diff', async (_e, repo, file, hash) => {
    const dir = String(repo || '').trim();
    const rel = String(file || '').trim();
    if (!dir || !rel) return { ok: false, err: '缺少仓库或文件路径' };
    // 1. 先备好跑 git 的壳子：下面「指定提交」那段也要用它（以前它声明在后面，
    //    历史页双击文件看改动会踩 TDZ ⇒ ReferenceError，表现就是「点了没反应」）
    const run = (args) => new Promise((resolve) => {
      execFile('git', ['-c', 'core.quotepath=false', '--no-optional-locks', '-C', dir, ...args],
        { windowsHide: true, maxBuffer: 16 << 20, timeout: 20000 },
        (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout || ''), err: String(stderr || (err && err.message) || '') }));
    });
    // 指定了提交 ⇒ 看那次提交里这个文件的改动（历史详情用）
    //   比较基准必须显式写死为「第一父提交 ↔ 本提交」：
    //   ① git show 对**合并提交**默认出的是 combined diff（只列相对所有父都不同的行），
    //      所以合并带进来的文件常常一个字节都不吐 —— 用户看到的就是「这个文件没有可显示的差异」；
    //   ② git show 还会带上 commit / Author / Date 抬头，预览里全是噪音（标题我们自己写）。
    //   根提交没有第一父 ⇒ 退回 show（等价于对着空树比），行为不变。
    if (hash) {
      const h = String(hash).trim();
      const p1 = await run(['rev-parse', '--verify', '--quiet', h + '^1']);
      const base = p1.ok ? String(p1.out || '').trim() : '';
      const rr = base
        ? await run(['diff', '--no-renames', '--no-color', base, h, '--', rel])
        : await run(['show', '--no-renames', '--no-color', '--format=', h, '--', rel]);
      if (!rr.ok) return { ok: false, err: String(rr.err || '').trim() || 'git diff 失败' };
      const body = String(rr.out || '').trim();
      if (!body) return { ok: false, err: '这次提交没有改动 ' + rel + '（合并提交按第一父对比；可能只是被合并带进来）' };
      const p2 = path.join(os.tmpdir(), 'dsh-git-diff-' + crypto.createHash('sha1').update(dir + '|' + h + '|' + rel).digest('hex').slice(0, 10) + '.txt');
      const head2 = '# ' + rel + ' @ ' + h.slice(0, 7) + (base ? '（对比 ' + base.slice(0, 7) + '）' : '（根提交）') + '\n\n';
      fs.writeFileSync(p2, head2 + body, 'utf8');
      return { ok: true, path: p2, bytes: Buffer.byteLength(body) };
    }
    if (!fs.existsSync(dir)) return { ok: false, err: '仓库目录不存在：' + dir };
    const [unstaged, staged, st] = await Promise.all([
      run(['diff', '--no-color', '--', rel]),
      run(['diff', '--cached', '--no-color', '--', rel]),
      run(['status', '--porcelain=v1', '--', rel])
    ]);
    if (!unstaged.ok) return { ok: false, err: unstaged.err || 'git diff 失败' };
    const parts = [];
    if (staged.out.trim()) parts.push('### 已暂存（staged）\n' + staged.out.trim());
    if (unstaged.out.trim()) parts.push('### 未暂存（working tree）\n' + unstaged.out.trim());
    // 未跟踪文件没有 diff：直接给前 400 行，标成新增
    if (!parts.length && /^\?\?/m.test(st.out)) {
      const p = path.join(dir, rel);
      if (fs.existsSync(p)) {
        const body = fs.readFileSync(p, 'utf8').split(/\r?\n/).slice(0, 400).map((l) => '+ ' + l).join('\n');
        parts.push('### 新文件（未跟踪）\n' + body);
      }
    }
    if (!parts.length) return { ok: false, err: '这个文件没有可显示的差异（可能没改动，或整份都是二进制）' };
    const head = '# ' + rel + '\n# 仓库：' + dir + '\n\n';
    const outPath = path.join(os.tmpdir(), 'dsh-git-diff-' + crypto.createHash('sha1').update(dir + '|' + rel).digest('hex').slice(0, 10) + '.txt');
    fs.writeFileSync(outPath, head + parts.join('\n\n'), 'utf8');
    return { ok: true, path: outPath, bytes: Buffer.byteLength(parts.join('\n')) };
  });

  // ---- git 两栏 diff（历史详情 / 与工作区比较）：只回补丁与两侧版本，排版交给预览面板 ----
  //   为什么不在主进程排版：行号、左右对齐、折叠都在显示层做；这里只说清「比的哪两个版本」「是不是二进制」。
  //   为什么用 git 的补丁而不自己算行级 diff：git 已经算过一遍了，前端再算一遍会和 git 的判定打架。
  ipcMain.handle('kun:git:diff2', async (_e, repo, file, opts) => {
    const dir = String(repo || '').trim();
    const rel = String(file || '').trim();
    const o = opts || {};
    const where = o.where === 'worktree' ? 'worktree' : 'commit';
    const h = String(o.hash || '').trim();
    if (!dir || !rel) return { ok: false, err: '缺少仓库或文件路径' };
    if (!fs.existsSync(dir)) return { ok: false, err: '仓库目录不存在：' + dir };
    if (!h) return { ok: false, err: '缺少提交号' };
    // 1) 先定左右两个版本：commit = 第一父 ↔ 本提交；worktree = 本提交 ↔ 磁盘
    //    根提交没有父 ⇒ 拿空树当左边（和 git show 对根提交的算法一致）
    const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
    let leftRev = '', rightRev = h, leftLabel = '', rightLabel = h.slice(0, 7);
    if (where === 'worktree') {
      leftRev = h; rightRev = ''; leftLabel = h.slice(0, 7); rightLabel = '工作区';
      if (!fs.existsSync(path.join(dir, rel))) return { ok: false, err: '工作区里没有这个文件（可能已删除）' };
    } else {
      const p1 = await gitRun(dir, ['rev-parse', '--verify', '--quiet', h + '^1'], 30000);
      leftRev = p1.ok ? String(p1.out || '').trim() : '';
      leftLabel = leftRev ? leftRev.slice(0, 7) : '（空）';
    }
    const a = leftRev || EMPTY_TREE;
    // 2) 二进制判定：numstat 对二进制只给 "-\t-"，不读内容也能认出来
    const statArgs = ['diff', '--numstat', '--no-renames', a];
    if (rightRev) statArgs.push(rightRev);
    statArgs.push('--', rel);
    const stt = await gitRun(dir, statArgs, 60000);
    if (!stt.ok) return { ok: false, err: String(stt.err || '').trim() || 'git diff --numstat 失败' };
    const binary = /^-\t-\t/m.test(String(stt.out || ''));
    // 3) 补丁：超过 4 MB 不往面板送（预览面板逐行建 DOM，几万行会把界面拖死）
    if (binary) return { ok: true, patch: '', binary: true, where, leftLabel, rightLabel, leftRev, rightRev, path: rel, bytes: 0 };
    const pargs = ['diff', '--no-color', '--no-renames', '--unified=3', a];
    if (rightRev) pargs.push(rightRev);
    pargs.push('--', rel);
    const pr = await gitRun(dir, pargs, 60000);
    if (!pr.ok) return { ok: false, err: String(pr.err || '').trim() || 'git diff 失败' };
    const patch = String(pr.out || '');
    if (Buffer.byteLength(patch) > 4 << 20) return { ok: false, err: '这次改动太大（超过 4 MB），先用命令行看：git diff ' + a + ' ' + (rightRev || '') + ' -- ' + rel };
    return { ok: true, patch, binary: false, where, leftLabel, rightLabel, leftRev, rightRev, path: rel, bytes: Buffer.byteLength(patch) };
  });

  // ---- git 切分支 / fetch（写操作：只动工作区，不改远程）----
  //   工作区有未提交改动时默认拒绝（force=true 才继续）——切分支会覆盖/带走改动，不能默默来。
  ipcMain.handle('kun:git:switch', async (_e, repo, name, opts) => {
    const dir = String(repo || '').trim();
    const target = String(name || '').trim();
    const force = !!(opts && opts.force);
    if (!dir || !target) return { ok: false, err: '缺少仓库或分支名' };
    if (!fs.existsSync(dir)) return { ok: false, err: '仓库目录不存在：' + dir };
    const run = (args) => new Promise((resolve) => {
      execFile('git', ['-c', 'core.quotepath=false', '--no-optional-locks', '-C', dir, ...args],
        { windowsHide: true, maxBuffer: 8 << 20, timeout: 60000 },
        (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout || ''), err: String(stderr || (err && err.message) || '') }));
    });
    const st = await run(['status', '--porcelain=v1']);
    const dirty = String(st.out).split(/\r?\n/).filter(Boolean).length;
    if (dirty && !force) return { ok: false, code: 'dirty', dirty, err: '工作区有 ' + dirty + ' 处未提交改动' };
    const isRemote = target.indexOf('/') > 0;                      // origin/xxx
    const localName = isRemote ? target.split('/').slice(1).join('/') : target;
    const r = isRemote ? await run(['switch', '-c', localName, '--track', target]) : await run(['switch', target]);
    if (!r.ok) return { ok: false, err: String(r.err || '').trim() || '切换失败' };
    return { ok: true, branch: localName, dirty, fromRemote: isRemote };
  });

  // ---- git 远端操作公共件（2026-11-18 宿主：fetch 要真有用、拉取要自己判冲突）----
  //   1. 一律 execFile（不经 shell），参数逐个传；超时 / maxBuffer 统一，失败原样交回 git 的 stderr
  //   2. --no-optional-locks：只读查询不抢 index.lock，别和外部编辑器 / 命令行的 git 打架
  function gitRun(dir, args, timeoutMs) {
    return new Promise((resolve) => {
      execFile('git', ['-c', 'core.quotepath=false', '--no-optional-locks', '-C', dir, ...args],
        { windowsHide: true, maxBuffer: 16 << 20, timeout: timeoutMs || 60000 },
        (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout || ''), err: String(stderr || (err && err.message) || '') }));
    });
  }
  // porcelain v1 -z：一条 = "XY 路径\0"；重命名/复制后面还跟一个「原路径」字段，必须一起读掉，
  //   否则下一条会被错位当成路径。中文、空格路径只有 -z 读法可靠，别用按行切。
  function parseStatusZ(out) {
    const parts = String(out || '').split('\0');
    const rows = [];
    for (let i = 0; i < parts.length; i++) {
      const rec = parts[i];
      if (!rec || rec.length < 4) continue;
      const code = rec.slice(0, 2);
      const p = rec.slice(3);
      if (code[0] === 'R' || code[0] === 'C') i++;      // 跳过紧随其后的原路径
      rows.push({ code, path: p });
    }
    return rows;
  }
  // NUL 分隔的路径清单（diff --name-only -z / ls-files -u -z 都用它）
  function splitZ(out) { return String(out || '').split('\0').filter(Boolean); }
  // 当前没标记解决的冲突文件（ls-files -u：record = "mode oid stage\tpath"）
  async function unmergedPaths(dir) {
    const r = await gitRun(dir, ['ls-files', '-u', '-z']);
    const rows = [];
    splitZ(r.out).forEach((rec) => {
      const tab = rec.indexOf('\t');
      if (tab >= 0) rows.push(rec.slice(tab + 1));
    });
    return Array.from(new Set(rows));
  }
  // git merge-tree（2.38+）：**不碰工作区、不动索引**地试算一次合并，exit 1 = 有冲突。
  //   返回 { supported, conflicts }；老 git 不认 --write-tree ⇒ supported=false，交给真合并兜底。
  async function mergeTreeConflicts(dir, upstream) {
    const r = await gitRun(dir, ['merge-tree', '--write-tree', '--no-messages', '-z', 'HEAD', upstream], 60000);
    if (r.ok) return { supported: true, conflicts: [] };
    const err = String(r.err || '');
    if (/unknown option|unknown switch|usage: git merge-tree/i.test(err)) return { supported: false, conflicts: [] };
    const rows = [];
    String(r.out || '').split('\0').forEach((rec, idx) => {
      if (!rec || idx === 0) return;                    // 第 1 段是试算出来的树 OID
      const tab = rec.indexOf('\t');
      if (tab >= 0) rows.push(rec.slice(tab + 1));      // "mode oid stage\tpath"
    });
    return { supported: true, conflicts: Array.from(new Set(rows)) };
  }
  // .git 目录的绝对路径（工作树里的 .git 可能是文件；rev-parse 已经处理好这种情况）
  async function gitDirPath(dir) {
    const r = await gitRun(dir, ['rev-parse', '--git-dir'], 30000);
    const raw = String(r.out || '').trim();
    if (!raw) return '';
    return path.isAbsolute(raw) ? raw : path.join(dir, raw);
  }
  // autostash（git merge --autostash 自己压的那条暂存）：恢复时撞车会留在 stash 顶部，主题固定是 autostash。
  //   用户自己的 stash 可能就在它下面，所以只认「顶部主题恰好是 autostash」这一条，绝不 stash pop 到别人的。
  async function stashTopIsAutostash(dir) {
    // 注意：别用 --format=%s —— stash 的 %s 是提交主题「On main: autostash」，
    //   默认 `git stash list` 输出的才是 reflog 消息「stash@{0}: autostash」，这里按后者认。
    const r = await gitRun(dir, ['stash', 'list'], 30000);
    const first = String(r.out || '').split(/\r?\n/).filter(Boolean)[0] || '';
    const msg = first.replace(/^stash@\{\d+\}:\s*/, '').trim();
    return r.ok && msg === 'autostash';
  }
  async function dropAutostashIfAny(dir) {
    if (!(await stashTopIsAutostash(dir))) return false;
    const r = await gitRun(dir, ['stash', 'drop'], 30000);
    return !!r.ok;
  }

  ipcMain.handle('kun:git:fetch', async (_e, repo) => {
    const dir = String(repo || '').trim();
    if (!dir || !fs.existsSync(dir)) return { ok: false, err: '仓库目录不存在：' + dir };
    // 1) 当前分支；detached 没有跟踪关系可认 ⇒ 退回 fetch 所有远端
    const br = await gitRun(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const branch = String(br.out || '').trim();
    const detached = !branch || branch === 'HEAD';
    // 2) **只 fetch 当前分支跟踪的那一个远端**：原来的 --all 会把无关 remote（本仓的 upstream 是原项目）
    //    也拉一遍，任意一个慢 / 要凭据就整体失败，宿主体感就是「fetch 没用」。
    let remote = '';
    if (!detached) remote = String((await gitRun(dir, ['config', '--get', 'branch.' + branch + '.remote'])).out || '').trim();
    const args = remote ? ['fetch', '--prune', remote] : ['fetch', '--prune', '--all'];
    const f = await gitRun(dir, args, 120000);
    if (!f.ok) return { ok: false, err: String(f.err || '').trim() || 'fetch 失败（网络或凭据？）' };
    // 3) fetch 完再算「本地缺哪些提交」：面板能说人话、还能列出取到了什么
    let upstream = '', behind = 0, ahead = 0, incoming = [];
    if (!detached) {
      upstream = String((await gitRun(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])).out || '').trim();
      if (upstream) {
        const cnt = await gitRun(dir, ['rev-list', '--left-right', '--count', upstream + '...HEAD']);
        const nums = String(cnt.out || '').trim().split(/\s+/);
        behind = Number(nums[0] || 0); ahead = Number(nums[1] || 0);
        if (behind) {
          const lg = await gitRun(dir, ['log', '--date=format:%m-%d %H:%M', '--pretty=%H|%h|%an|%ad|%s', 'HEAD..' + upstream, '-20']);
          incoming = String(lg.out || '').split(/\r?\n/).filter(Boolean).map((l) => {
            const p = l.split('|');
            return { full: p[0], hash: p[1], author: p[2], date: p[3], subject: p.slice(4).join('|') };
          });
        }
      }
    }
    return { ok: true, branch: detached ? '' : branch, remote: remote || '(all remotes)', upstream, behind, ahead, incoming, out: String(f.out || '').trim() };
  });

  // ---- git push / pull（右键菜单的 Push / Update）----
  //   为什么单开两条：提交区的「Commit and Push」只覆盖“先提交再推”；从别的分支切过来、
  //   或本地早有提交只想推上去 / 只想把远程更新拉下来时，需要一个不碰工作区的独立入口。
  //   push：有 upstream 直接 push，没 upstream 就 -u origin <当前分支>；detached HEAD 拒绝（推不出去，也不知道推哪条）。
  //   pull（Update）：具体判定见下面 kun:git:pull 的注释（先判冲突，无冲突直接合）。
  ipcMain.handle('kun:git:push', async (_e, repo) => {
    const dir = String(repo || '').trim();
    if (!dir) return { ok: false, err: '缺少仓库路径' };
    if (!fs.existsSync(dir)) return { ok: false, err: '仓库目录不存在：' + dir };
    const run = (args) => new Promise((resolve) => {
      execFile('git', ['-c', 'core.quotepath=false', '--no-optional-locks', '-C', dir, ...args],
        { windowsHide: true, maxBuffer: 16 << 20, timeout: 120000 },
        (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout || ''), err: String(stderr || (err && err.message) || '') }));
    });
    const br = await run(['rev-parse', '--abbrev-ref', 'HEAD']);
    const branch = String(br.out || '').trim();
    if (!branch || branch === 'HEAD') return { ok: false, code: 'detached', err: '当前是 detached HEAD，先切到分支再推' };
    const up = await run(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
    const upstream = String(up.out || '').trim();
    const hasUp = up.ok && !!upstream;
    const p = hasUp ? await run(['push']) : await run(['push', '-u', 'origin', branch]);
    if (!p.ok) {
      const err = String(p.err || '').trim() || 'git push 失败（网络或凭据？）';
      // 非快进 = 远程有本地没有的提交，界面提示先 Update，不替用户强制推
      const code = /non-fast-forward|fetch first|rejected|behind/i.test(err) ? 'behind' : 'err';
      return { ok: false, code, err };
    }
    return { ok: true, branch, upstream: hasUp ? upstream : ('origin/' + branch), newUpstream: !hasUp, out: String(p.out || '').trim() };
  });

  // ---- git pull（Update）：先 fetch，再**先判冲突**；没冲突直接合，有冲突交给面板解决 ----
  //   宿主 2026-11-18：「有冲突让我通过工具先解决冲突再合并，没有冲突就直接合并，不用询问」。
  //   2026-12-01 改口径（宿主：「stash 会出现丢失代码的问题」）：**整条链路不再用 --autostash**。
  //     ① 本地改动会跟远程撞上 ⇒ 直接挡下（code=blocked-local），列出文件让用户先提交，工作区一个字不动；
  //     ② 暂存区不干净（git 合并会拿索引当旧树）⇒ 同样挡下（code=blocked-staged），不替用户暂存；
  //     ③ 提交级冲突 ⇒ merge-tree 试算先列出来，点「合并并解决冲突」才真合，冲突留在工作区逐个编辑；
  //     ④ 合并留下的现场就是 MERGE_HEAD + 冲突标记 + 索引三份，全部标记解决后「完成合并」。
  //   allowConflict=true（面板「合并并解决冲突」按钮）才真的合入并留下冲突标记，供面板逐个处理。
  ipcMain.handle('kun:git:pull', async (_e, repo, opts) => {
    const dir = String(repo || '').trim();
    const o = opts || {};
    const mode = o.mode === 'rebase' ? 'rebase' : 'merge';   // 默认合并：不再问「合并还是变基」
    const allowConflict = !!o.allowConflict;
    if (!dir) return { ok: false, err: '缺少仓库路径' };
    if (!fs.existsSync(dir)) return { ok: false, err: '仓库目录不存在：' + dir };
    // 0) 上一次合并还留着现场（或旧版本留下的 autostash）：先收尾，别再叠一次合并
    const gd0 = await gitDirPath(dir);
    if (gd0 && fs.existsSync(path.join(gd0, 'MERGE_HEAD'))) return { ok: false, code: 'merging', err: '上一次合并还没收尾：先在冲突卡里完成或放弃，再更新' };
    if (await stashTopIsAutostash(dir)) return { ok: false, code: 'merging', err: '上一次拉取留下的本地改动还没收尾：先在冲突卡里完成或放弃更新，再更新' };
    // 1) 分支与 upstream：detached / 没跟踪就没法拉
    const br = await gitRun(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const branch = String(br.out || '').trim();
    if (!branch || branch === 'HEAD') return { ok: false, code: 'detached', err: '当前是 detached HEAD，先切到分支再拉' };
    const up = await gitRun(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
    const upstream = String(up.out || '').trim();
    if (!up.ok || !upstream) return { ok: false, code: 'no-upstream', err: '当前分支没有 upstream；先 Push 一次建立跟踪' };
    // 2) fetch 当前分支跟踪的远端（同 fetch 的口径，不用 --all）
    const remote = String((await gitRun(dir, ['config', '--get', 'branch.' + branch + '.remote'])).out || '').trim();
    const f = await gitRun(dir, ['fetch', '--prune', remote || 'origin'], 120000);
    if (!f.ok) return { ok: false, code: 'fetch', err: String(f.err || '').trim() || 'fetch 失败（网络或凭据？）' };
    // 3) 引用层面算落后/领先（和工作区脏不脏无关）
    const cnt = await gitRun(dir, ['rev-list', '--left-right', '--count', upstream + '...HEAD']);
    const nums = String(cnt.out || '').trim().split(/\s+/);
    const behind = Number(nums[0] || 0);
    const ahead = Number(nums[1] || 0);
    if (!behind) return { ok: true, upToDate: true, branch, upstream, behind: 0, ahead, mode };
    // 4) 预检：分「挡住合并」和「提交级冲突」两类，两种都不动工作区
    //    4.1 本地未提交改动 vs 远程改动（以 merge-base 为界，只看远程这侧改了哪些文件）
    const diffHead = await gitRun(dir, ['diff', '--name-only', '--no-renames', '-z', 'HEAD...' + upstream]);
    if (!diffHead.ok) return { ok: false, code: 'err', behind, ahead, err: String(diffHead.err || '').trim() || '两段历史没有共同起点，git 拒绝合并' };
    const incomingChanged = splitZ(diffHead.out);
    const incomingAdded = splitZ((await gitRun(dir, ['diff', '--name-only', '--no-renames', '--diff-filter=A', '-z', 'HEAD...' + upstream])).out);
    const st = parseStatusZ((await gitRun(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])).out);
    const dirtyMap = new Map(), untrackedMap = new Map();
    st.forEach((r) => { if (r.code === '??') untrackedMap.set(r.path, 1); else dirtyMap.set(r.path, r.code); });
    const dirtyHit = incomingChanged.filter((p) => dirtyMap.has(p));
    const untrackedHit = incomingAdded.filter((p) => untrackedMap.has(p));
    const stagedList = st.filter((r) => r.code[0] !== ' ' && r.code[0] !== '?').map((r) => r.path);
    //    4.2 提交级冲突：merge-tree 试算（不碰工作区）；快进时不可能冲突，跳过省一次进程
    const mt = ahead ? await mergeTreeConflicts(dir, upstream) : { supported: true, conflicts: [] };
    const commitConflicts = mt.conflicts;
    //    4.3 本地改动会挡住合并 ⇒ **绝不 stash**（2026-12-01 宿主：stash 恢复撞车会丢代码）。
    //        直接把清单交回面板：先提交或撤销，工作区一个字不动。
    //        只挡「和远程改动撞上」的文件；没撞上的脏文件 git 自己留着，不用管。
    if (dirtyHit.length || untrackedHit.length) {
      return {
        ok: false, code: 'blocked-local', branch, upstream, behind, ahead, mode,
        dirtyHit, untrackedHit, commitConflicts,
        err: '本地有 ' + (dirtyHit.length + untrackedHit.length) + ' 个文件会挡住合并'
      };
    }
    //    4.4 暂存区不干净：git 2.45 分叉合并会拿索引当旧树比较，直接拒单 —— 也不 stash，先提交
    if (ahead > 0 && stagedList.length) {
      return {
        ok: false, code: 'blocked-staged', branch, upstream, behind, ahead, mode,
        staged: stagedList, commitConflicts,
        err: '暂存区还有 ' + stagedList.length + ' 个文件没提交'
      };
    }
    //    4.5 纯提交级冲突：先列出来，用户点「合并并解决冲突」才真合
    if (commitConflicts.length && !allowConflict) {
      return {
        ok: false, code: 'conflict', branch, upstream, behind, ahead, mode,
        dirtyHit: [], untrackedHit: [], commitConflicts,
        canForceMerge: mode === 'merge',
        err: '合并会冲突：' + commitConflicts.length + ' 个文件'
      };
    }
    // 5) 合并：**不再带 --autostash**。分叉默认 merge，能快进就快进。
    const args = mode === 'rebase' ? ['rebase', upstream]
      : (ahead ? ['merge', '--no-edit', upstream] : ['merge', '--ff-only', upstream]);
    const m = await gitRun(dir, args, 120000);
    if (!m.ok) {
      const err = String(m.err || '').trim() || '更新失败';
      if (mode === 'rebase') {
        await gitRun(dir, ['rebase', '--abort']);
        return { ok: false, code: 'rebase-conflict', behind, ahead, err };
      }
      // merge 留下的冲突：**保留现场**（MERGE_HEAD + 工作区冲突标记 + 索引三份），
      //   不自动 abort；面板打开合并编辑器逐个文件解决，全部标记解决后「完成合并」。
      const unmerged = await unmergedPaths(dir);
      if (unmerged.length) {
        return { ok: false, code: 'conflict', mergeInProgress: true, behind, ahead, mode, dirtyHit: [], untrackedHit: [], commitConflicts: [], unmerged, err };
      }
      // 工作区挡住（本地改动 / 未跟踪文件被覆盖）或其它失败：回滚，别留半截合并
      await gitRun(dir, ['merge', '--abort']);
      const code = /would be overwritten|commit your changes|Please commit/i.test(err) ? 'worktree' : 'err';
      return { ok: false, code, behind, ahead, err };
    }
    return { ok: true, branch, upstream, behind, ahead, mode: (mode === 'rebase' ? 'rebase' : (ahead ? 'merge' : 'ff')), out: String(m.out || '').trim() };
  });

  // ---- git 冲突解决（合并留在工作区时，面板逐个文件处理）----
  //   take：用某一侧整份覆盖（ours = 本地分支，theirs = 远程被合进来的那份），再 git add 标记已解决。
  //   只动冲突文件，不碰别的路径；路径逐个走 argv，不经 shell。
  ipcMain.handle('kun:git:conflict:take', async (_e, repo, file, side) => {
    const dir = String(repo || '').trim();
    const rel = String(file || '').trim();
    const which = side === 'theirs' ? '--theirs' : '--ours';
    if (!dir || !rel) return { ok: false, err: '缺少仓库或文件路径' };
    if (!fs.existsSync(dir)) return { ok: false, err: '仓库目录不存在：' + dir };
    // 0) 先确认它现在真的是冲突文件（ui 可能停在旧一帧，别对着普通文件乱 checkout / rm）
    const stages = await gitRun(dir, ['ls-files', '-u', '-z', '--', rel], 60000);
    const recs = splitZ(stages.out);
    if (!recs.length) return { ok: false, err: '这个文件当前没有冲突标记（可能已在别处解决）' };
    // 1) 这一侧有没有版本？stage 2 = 本地（ours），stage 3 = 远程（theirs）。
    //    没有版本 = 那一侧把这个文件删了 ⇒「取这一侧」就是删除（删除/修改型冲突也才能收尾）。
    const want = which === '--ours' ? '2' : '3';
    let hasSide = false;
    recs.forEach((rec) => {
      const tab = rec.indexOf('\t');
      if (tab < 0) return;
      const meta = rec.slice(0, tab).split(' ');
      if (meta[2] === want) hasSide = true;
    });
    if (!hasSide) {
      const rm = await gitRun(dir, ['rm', '-f', '--', rel], 60000);
      if (!rm.ok) return { ok: false, err: String(rm.err || '').trim() || '删除该侧版本失败' };
      return { ok: true, path: rel, side: which === '--theirs' ? 'theirs' : 'ours', deleted: true };
    }
    const t = await gitRun(dir, ['checkout', which, '--', rel], 60000);
    if (!t.ok) return { ok: false, err: String(t.err || '').trim() || '取该版本失败' };
    const a = await gitRun(dir, ['add', '-A', '--', rel], 60000);
    if (!a.ok) return { ok: false, err: String(a.err || '').trim() || 'git add 失败' };
    return { ok: true, path: rel, side: which === '--theirs' ? 'theirs' : 'ours' };
  });
  ipcMain.handle('kun:git:conflict:mark', async (_e, repo, file) => {
    const dir = String(repo || '').trim();
    const rel = String(file || '').trim();
    if (!dir || !rel) return { ok: false, err: '缺少仓库或文件路径' };
    if (!fs.existsSync(dir)) return { ok: false, err: '仓库目录不存在：' + dir };
    const a = await gitRun(dir, ['add', '-A', '--', rel], 60000);
    if (!a.ok) return { ok: false, err: String(a.err || '').trim() || 'git add 失败' };
    return { ok: true, path: rel };
  });
  // ---- 冲突文件的合并编辑器数据（2026-12-01 宿主：参考 IDEA，选文件 → 手动解决 → 继续合并）----
  //   三份版本都从索引里取（:1 基 / :2 本地 / :3 远程），工作区那份带冲突标记，原样交给编辑器。
  //   这样「用本地 / 用远程 / 自己改」三种解法都有依据，不靠 stash 中转。
  ipcMain.handle('kun:git:conflict:detail', async (_e, repo, file) => {
    const dir = String(repo || '').trim();
    const rel = String(file || '').trim();
    if (!dir || !rel) return { ok: false, err: '缺少仓库或文件路径' };
    if (!fs.existsSync(dir)) return { ok: false, err: '仓库目录不存在：' + dir };
    // 1) 必须是「还没标记解决的冲突文件」，别对着普通文件开编辑器
    const recs = splitZ((await gitRun(dir, ['ls-files', '-u', '-z', '--', rel], 60000)).out);
    if (!recs.length) return { ok: false, err: '这个文件当前没有冲突（可能已经标记解决了）' };
    // 2) 三份版本（哪一侧删了文件，那一份就是空串）
    const readStage = async (stage) => {
      const r = await gitRun(dir, ['show', ':' + stage + ':' + rel], 60000);
      return r.ok ? String(r.out || '') : '';
    };
    const [base, ours, theirs] = await Promise.all([readStage(1), readStage(2), readStage(3)]);
    // 3) 工作区当前内容（带 <<<<<<< / ======= / >>>>>>> 标记）
    const abs = path.join(dir, rel);
    let merged = '';
    try { merged = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : ''; } catch (e) { merged = ''; }
    // 4) 二进制（含 NUL）不摊编辑器，免得把文件写坏
    const binary = /\u0000/.test(merged) || /\u0000/.test(ours) || /\u0000/.test(theirs);
    return { ok: true, path: rel, base, ours, theirs, merged, binary };
  });
  // 写回解决结果并 git add：编辑器点「保存并标记已解决」走这条。
  //   ⛔ 只写这一个路径：路径必须落在仓库里（防 ../../ 跳出去），写盘前再确认一次它还是冲突文件。
  ipcMain.handle('kun:git:conflict:resolve', async (_e, repo, file, text) => {
    const dir = String(repo || '').trim();
    const rel = String(file || '').trim();
    const body = String(text == null ? '' : text);
    if (!dir || !rel) return { ok: false, err: '缺少仓库或文件路径' };
    if (!fs.existsSync(dir)) return { ok: false, err: '仓库目录不存在：' + dir };
    const root = path.resolve(dir) + path.sep;
    const abs = path.resolve(dir, rel);
    if (!abs.startsWith(root)) return { ok: false, err: '路径不在仓库里：' + rel };
    // 1) 仍是冲突文件？已解决过就别覆盖（用户可能刚在别处改好）
    const recs = splitZ((await gitRun(dir, ['ls-files', '-u', '-z', '--', rel], 60000)).out);
    if (!recs.length) return { ok: false, err: '这个文件已经标记解决过了（要改就重新打开它）' };
    // 2) 写盘：换行风格跟原文件走（Windows 仓里是 CRLF，别整份改成 LF）
    let eol = '\n';
    try { if (fs.existsSync(abs) && /\r\n/.test(fs.readFileSync(abs, 'utf8'))) eol = '\r\n'; } catch (e) { eol = '\n'; }
    const outText = eol === '\n' ? body : body.split('\n').join('\r\n');
    const tmp = abs + '.dsh-resolve.tmp';
    try {
      fs.writeFileSync(tmp, outText, 'utf8');
      fs.renameSync(tmp, abs);
    } catch (e) {
      // 清临时文件失败也要留痕：这层失败通常意味着目标文件被别的程序占着，报错要能对上证据
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (e2) { log('[git] 冲突写回后清临时文件失败：' + tmp + ' · ' + String((e2 && e2.message) || e2)); }
      return { ok: false, err: '写入失败：' + String((e && e.message) || e) };
    }
    // 3) git add 标记已解决（还留冲突标记也允许，但面板会提醒先删掉）
    const a = await gitRun(dir, ['add', '-A', '--', rel], 60000);
    if (!a.ok) return { ok: false, err: String(a.err || '').trim() || 'git add 失败' };
    const leftover = /^(<<<<<<<|=======|>>>>>>>)/m.test(body);
    return { ok: true, path: rel, bytes: Buffer.byteLength(outText), leftoverMarkers: leftover };
  });

  ipcMain.handle('kun:git:conflict:continue', async (_e, repo) => {
    const dir = String(repo || '').trim();
    if (!dir) return { ok: false, err: '缺少仓库路径' };
    if (!fs.existsSync(dir)) return { ok: false, err: '仓库目录不存在：' + dir };
    // 1) 还有没标记解决的冲突 ⇒ 拒绝：不能把半截合并提交上去
    const unmerged = await unmergedPaths(dir);
    if (unmerged.length) return { ok: false, code: 'unmerged', files: unmerged, err: '还有 ' + unmerged.length + ' 个文件没标记已解决' };
    const gd = await gitDirPath(dir);
    // 2) 没有 MERGE_HEAD = 拉取已经完成，只是 --autostash 恢复本地改动时撞了：
    //    全部标记解决 ⇒ 丢掉 autostash（内容已经在工作区 / 索引里），不需要再提交。
    if (!gd || !fs.existsSync(path.join(gd, 'MERGE_HEAD'))) {
      const had = await stashTopIsAutostash(dir);
      const dropped = await dropAutostashIfAny(dir);
      if (had && !dropped) return { ok: false, err: '冲突已解决，但 autostash 没删掉（可能被锁）；再点一次「完成」' };
      return { ok: true, concluded: 'local', dropped };
    }
    // 3) 真正的合并现场：git commit --no-edit 收尾（Git 此时会把 autostash 一并恢复）
    const c = await gitRun(dir, ['commit', '--no-edit'], 120000);
    if (!c.ok) {
      // 提交失败，但 autostash 可能已经应用并留下冲突（Git 有时退出码仍是 0，所以下面再查一次）
      const afterErr = await unmergedPaths(dir);
      if (afterErr.length) return { ok: false, code: 'local-conflict', mergeInProgress: false, unmerged: afterErr, stashed: true, err: '合并已提交，但本地改动恢复时冲突：' + afterErr.length + ' 个文件' };
      return { ok: false, err: String(c.err || '').trim() || '合并收尾失败' };
    }
    // 4) 提交成功后再查：autostash 在提交之后才应用，撞车会留下未合并条目
    const after = await unmergedPaths(dir);
    if (after.length) return { ok: false, code: 'local-conflict', mergeInProgress: false, unmerged: after, stashed: true, err: '合并已提交，但本地改动恢复时冲突：' + after.length + ' 个文件' };
    const had = await stashTopIsAutostash(dir);
    const dropped = await dropAutostashIfAny(dir);
    if (had && !dropped) return { ok: false, err: '合并已完成，但 autostash 没删掉（可能被锁）；再点一次「完成」' };
    return { ok: true, concluded: 'merge', dropped, out: String(c.out || '').trim() };
  });
  ipcMain.handle('kun:git:conflict:abort', async (_e, repo) => {
    const dir = String(repo || '').trim();
    if (!dir) return { ok: false, err: '缺少仓库路径' };
    if (!fs.existsSync(dir)) return { ok: false, err: '仓库目录不存在：' + dir };
    const gd = await gitDirPath(dir);
    // 1) 合并还没提交：merge --abort（Git 会把 autostash 一起还回来）
    if (gd && fs.existsSync(path.join(gd, 'MERGE_HEAD'))) {
      const r = await gitRun(dir, ['merge', '--abort'], 60000);
      if (!r.ok) return { ok: false, err: String(r.err || '').trim() || '放弃合并失败' };
      return { ok: true, undone: 'merge' };
    }
    // 2) 合并已提交、只是本地改动恢复时冲突：回到合并前的 ORIG_HEAD，再把 autostash 恢复出来
    //    冲突可能已经全部标记解决（unmerged 为空）但「完成」还没点 ⇒ 同样允许放弃（丢掉解决结果、恢复脏改动）。
    if (!(await stashTopIsAutostash(dir))) return { ok: false, err: '当前没有可放弃的更新' };
    const origR = await gitRun(dir, ['rev-parse', 'ORIG_HEAD'], 30000);
    const orig = String(origR.out || '').trim();
    if (!orig) return { ok: false, err: '读不到合并前的 ORIG_HEAD，无法自动撤回' };
    const anc = await gitRun(dir, ['merge-base', '--is-ancestor', orig, 'HEAD'], 30000);
    if (!anc.ok) return { ok: false, err: 'ORIG_HEAD 不在当前历史里（之后可能又做过别的操作），为安全不自动 reset' };
    const rs = await gitRun(dir, ['reset', '--hard', orig], 60000);
    if (!rs.ok) return { ok: false, err: String(rs.err || '').trim() || '回到合并前失败' };
    const pop = await gitRun(dir, ['stash', 'pop'], 120000);
    if (!pop.ok) return { ok: false, undone: 'partial', err: '已回到拉取前，但本地改动恢复失败（autostash 还在，别丢）：' + (String(pop.err || '').trim() || 'stash pop 失败') };
    return { ok: true, undone: 'local' };
  });

  // ---- git 单次提交的文件清单（历史详情用）：git show --name-status ----
  ipcMain.handle('kun:git:show', async (_e, repo, hash) => {
    const dir = String(repo || '').trim();
    const h = String(hash || '').trim();
    if (!dir || !h) return { ok: false, err: '缺少仓库或提交号' };
    if (!fs.existsSync(dir)) return { ok: false, err: '仓库目录不存在：' + dir };
    const out = await new Promise((resolve) => {
      execFile('git', ['-c', 'core.quotepath=false', '--no-optional-locks', '-C', dir, 'show', '--no-renames', '--name-status', '--format=', h],
        { windowsHide: true, maxBuffer: 16 << 20, timeout: 20000 },
        (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout || ''), err: String(stderr || (err && err.message) || '') }));
    });
    if (!out.ok) return { ok: false, err: String(out.err || '').trim() || 'git show 失败' };
    const files = String(out.out).split(/\r?\n/).filter(Boolean).map((l) => {
      const p = l.split('\t');
      return { code: (p[0] || '').slice(0, 1) || 'M', path: p[1] || '' };
    }).filter((x) => x.path);
    return { ok: true, hash: h, files };
  });

  // ---- git checkout 某个提交（detached HEAD）：右键菜单用 ----
  ipcMain.handle('kun:git:checkout', async (_e, repo, rev, opts) => {
    const dir = String(repo || '').trim();
    const target = String(rev || '').trim();
    const force = !!(opts && opts.force);
    if (!dir || !target) return { ok: false, err: '缺少仓库或提交号' };
    if (!fs.existsSync(dir)) return { ok: false, err: '仓库目录不存在：' + dir };
    const run = (args) => new Promise((resolve) => {
      execFile('git', ['-c', 'core.quotepath=false', '--no-optional-locks', '-C', dir, ...args],
        { windowsHide: true, maxBuffer: 8 << 20, timeout: 60000 },
        (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout || ''), err: String(stderr || (err && err.message) || '') }));
    });
    const st = await run(['status', '--porcelain=v1']);
    const dirty = String(st.out).split(/\r?\n/).filter(Boolean).length;
    if (dirty && !force) return { ok: false, code: 'dirty', dirty, err: '工作区有 ' + dirty + ' 处未提交改动' };
    const r = await run(['switch', '--detach', target]);
    if (!r.ok) return { ok: false, err: String(r.err || '').trim() || 'checkout 失败' };
    return { ok: true, rev: target, dirty };
  });

  // ---- git commit / commit and push（IDEA Local Changes 的提交区）----
  //   只提交勾选的路径：先 git add -A -- <paths>，再 git commit -F <msg> -- <paths>，
  //   这样不会把别人已暂存的内容带进来。
  //   消息不校验格式：面板是给人手写的，写什么就提交什么；type(scope) 只约束 AI 代办的提交。
  ipcMain.handle('kun:git:commit', async (_e, repo, files, message, opts) => {
    const dir = String(repo || '').trim();
    const o = opts || {};
    const paths = (Array.isArray(files) ? files : []).map(String).filter(Boolean);
    const msg = String(message || '').trim();
    if (!dir) return { ok: false, err: '缺少仓库路径' };
    if (!fs.existsSync(dir)) return { ok: false, err: '仓库目录不存在：' + dir };
    if (!paths.length) return { ok: false, err: '没有勾选要提交的文件' };
    if (!msg && !o.amend) return { ok: false, err: '提交信息不能为空' };
    // 合并没收尾时拒绝提交：git commit -- <paths> 会把半截合并提交上去，先让面板把冲突处理完
    const gd = await gitDirPath(dir);
    if (gd && fs.existsSync(path.join(gd, 'MERGE_HEAD'))) return { ok: false, code: 'merging', err: '合并还没收尾：先在冲突卡里完成或放弃合并，再提交' };
    // autostash 还压在 stash 顶部 = 拉取的本地改动没收尾（冲突可能已全部标记，但没点「完成」）
    if (await stashTopIsAutostash(dir)) return { ok: false, code: 'merging', err: '拉取留下的本地改动还没收尾：先在冲突卡里点「完成」或「放弃更新」，再提交' };
    const run = (args) => new Promise((resolve) => {
      execFile('git', ['-c', 'core.quotepath=false', '--no-optional-locks', '-C', dir, ...args],
        { windowsHide: true, maxBuffer: 16 << 20, timeout: 120000 },
        (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout || ''), err: String(stderr || (err && err.message) || '') }));
    });
    const add = await run(['add', '-A', '--', ...paths]);
    if (!add.ok) return { ok: false, err: String(add.err || '').trim() || 'git add 失败' };
    const msgFile = path.join(os.tmpdir(), 'dsh-git-msg-' + Date.now() + '.txt');
    fs.writeFileSync(msgFile, msg, 'utf8');
    const args = ['commit'];
    if (msg) args.push('-F', msgFile);
    else args.push('--no-edit');
    if (o.amend) args.push('--amend');
    args.push('--', ...paths);
    const c = await run(args);
    try { fs.unlinkSync(msgFile); } catch (e) { warnOnce("main", e) }
    if (!c.ok) return { ok: false, err: String(c.err || '').trim() || 'git commit 失败' };
    let pushed = null;
    let pushErr = '';
    if (o.push) {
      const br = await run(['rev-parse', '--abbrev-ref', 'HEAD']);
      const branch = String(br.out || '').trim();
      if (!branch || branch === 'HEAD') return { ok: true, pushed: false, pushErr: '当前是 detached HEAD，不能 push' };
      const up = await run(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
      const hasUp = up.ok && String(up.out || '').trim();
      const p = hasUp ? await run(['push']) : await run(['push', '-u', 'origin', branch]);
      pushed = !!p.ok;
      pushErr = p.ok ? '' : (String(p.err || '').trim() || 'git push 失败');
    }
    return { ok: true, pushed: pushed, pushErr: pushErr };
  });

  // ---- 按分支/引用取历史（分支下拉双击 = 看该分支的提交）----
  ipcMain.handle('kun:git:log', async (_e, repo, rev) => {
    const dir = String(repo || '').trim();
    const ref = String(rev || '').trim() || 'HEAD';
    if (!dir) return { ok: false, err: '缺少仓库路径' };
    if (!fs.existsSync(dir)) return { ok: false, err: '仓库目录不存在：' + dir };
    const r = await new Promise((resolve) => {
      execFile('git', ['-c', 'core.quotepath=false', '--no-optional-locks', '-C', dir, 'log', ref, '-60', '--date=format:%m-%d %H:%M', '--pretty=%H|%h|%an|%ad|%p|%s'],
        { windowsHide: true, maxBuffer: 16 << 20, timeout: 20000 },
        (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout || ''), err: String(stderr || (err && err.message) || '') }));
    });
    if (!r.ok) return { ok: false, err: String(r.err || '').trim() || '读不到该分支的历史' };
    const commits = String(r.out).split(/\r?\n/).filter(Boolean).map((l) => {
      const p = l.split('|');
      return { full: p[0], hash: p[1], author: p[2], date: p[3], parents: p[4] || '', subject: p.slice(5).join('|') };
    });
    return { ok: true, rev: ref, commits };
  });

  // ---- git 面板的本机配置：变更单（自定义命名的文件分组）+ 不参与提交的路径规则 ----
  //   2026-11-17 宿主：「idea 里的 new changelist」+「指定某个区域的文件不参与提交」。
  //   落 外壳\data\git-变更单.json（本机运行数据，不入库，.gitignore 已挡 data/）；按仓库绝对路径分桶，切项目不串。
  const GIT_CFG_FILE = path.join(SHELL_DATA_DIR, 'git-变更单.json');
  // 同一个仓库在 Windows 上可能写成 D:\x / d:/x / D:\x\ 三种样子：归一后认同一个桶，别让变更单分家
  function repoKeyOf(p) {
    return String(p == null ? '' : p).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  }
  async function readGitCfg() {
    try {
      const o = JSON.parse(await fs.promises.readFile(GIT_CFG_FILE, 'utf8'));
      return (o && typeof o === 'object' && !Array.isArray(o)) ? o : { v: 1, repos: {} };
    } catch (e) {
      // 文件不存在 = 还没建过，按空配置起；读坏了（半截 JSON / 权限）要留痕，别让人以为配置自己没了
      if (e && e.code !== 'ENOENT') warnOnce('git-变更单', e);
      return { v: 1, repos: {} };
    }
  }
  ipcMain.handle('kun:git:lists-get', async () => ({ ok: true, data: await readGitCfg() }));
  ipcMain.handle('kun:git:lists-set', async (_e, repo, one) => {
    const key = String(repo || '').trim();
    if (!key) return { ok: false, err: '缺少仓库路径' };
    if (!one || typeof one !== 'object' || Array.isArray(one)) return { ok: false, err: '配置格式不对（要一个对象）' };
    // 读-改-写：只覆盖本仓库这一桶，另一个窗口管别的仓库时不会被我这边的旧快照冲掉
    const all = await readGitCfg();
    if (!all.repos || typeof all.repos !== 'object' || Array.isArray(all.repos)) all.repos = {};
    // 已有桶的路径写法不同（大小写 / 斜杠 / 末尾斜杠）就写回旧桶，不新开一份
    const norm = repoKeyOf(key);
    const prior = Object.keys(all.repos).filter((k) => repoKeyOf(k) === norm)[0];
    all.repos[prior || key] = one;
    all.v = 1;
    let text = '';
    try { text = JSON.stringify(all, null, 2); } catch (e) { return { ok: false, err: '配置序列化失败：' + String((e && e.message) || e) }; }
    if (text.length > (2 << 20)) return { ok: false, err: '配置过大（>2MB），没有写入' };
    try {
      await fs.promises.mkdir(path.dirname(GIT_CFG_FILE), { recursive: true });
      // 1) 先写临时文件再 rename：写到一半断电也不会留下半截 JSON
      const tmp = GIT_CFG_FILE + '.' + process.pid + '.tmp';
      await fs.promises.writeFile(tmp, text, 'utf8');
      await fs.promises.rename(tmp, GIT_CFG_FILE);
      return { ok: true };
    } catch (e) { return { ok: false, err: String((e && e.message) || e) }; }
  });
};