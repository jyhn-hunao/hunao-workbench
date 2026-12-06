// git-worker.js —— 在 worker 线程里跑 git（2026-12-04）
//
// 为什么要有这个文件：
//   Windows 上 `child_process` 的 CreateProcessW 是**同步调用**，跑在调用它的那个线程的事件循环里。
//   本机实测一次 spawn git.exe 约 50~70ms（三套虚拟显示驱动 + Defender 实时扫描会更慢）。
//   `kun:git:panel` 一次并发 9 个 git ⇒ 主进程同步阻塞 494 / 631 / 516 / 643ms（server.log 实测），
//   而 Git 面板每 2s 一拍、每 20s 一次全量 ⇒ 主进程周期性被堵死。
//   主进程既是窗口消息泵又是 IPC 出口，被堵住时**全 app 每个按钮都要排队**，这就是「每个功能都卡」的机制。
//
// 解法：把「创建进程」这件事挪到 worker 线程。worker 有独立的事件循环和独立的 OS 线程，
//   CreateProcessW 在那里阻塞不会影响主线程；主线程只做 postMessage，零阻塞。
//
// 协议：主 → { id, dir, args[], timeout }；worker → { id, ok, out, err }
//   一次一条，不并发（worker 内部串行，天然限流；git 本身也不适合并发抢 index 锁）。
'use strict';

const { parentPort } = require('worker_threads');
const { execFile } = require('child_process');

parentPort.on('message', function (job) {
  const id = job && job.id;
  const dir = String((job && job.dir) || '');
  const args = (job && job.args) || [];
  if (!dir) {
    parentPort.postMessage({ id: id, ok: false, out: '', err: '缺仓库目录' });
    return;
  }
  execFile('git', ['-c', 'core.quotepath=false', '--no-optional-locks', '-C', dir].concat(args),
    { windowsHide: true, maxBuffer: 8 << 20, timeout: (job && job.timeout) || 20000 },
    function (err, stdout, stderr) {
      parentPort.postMessage({
        id: id,
        ok: !err,
        out: String(stdout || ''),
        err: String(stderr || (err && err.message) || '')
      });
    });
});
