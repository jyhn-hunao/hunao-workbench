// rules.js —— 危险命令判定（纯函数，不碰 ctx / 文件系统，方便一秒钟验一遍）
//
// 判据只有一条：**不可逆 + 影响面超过工作台**。
// 宁可少列：误伤（把正常活拦掉）比放过更贵，所以每条规则都要能说出「为什么它不可逆」；
// 判断不确定的一律不进这张表，放到日志里人工看。
//
// 为什么要有它：工作台是一个 agent 挂全套工具（pwsh / fs / git），
// 权限边界原来只写在人格卡里（「动钱动账号走回执」），那是文字纪律、不是硬门。
// 工具面按场景收窄在引擎 0.2.2 走不通（tool-policy 的 allow/deny 两个坑见 cordis.patch.yml），
// 但「哪些命令一律不许跑」可以在工具层硬拦 —— 这里就是那道门。

/** 归一化：折叠空白（与 省token守卫 同口径） */
export function norm(cmd) {
  return String(cmd || '').replace(/\s+/g, ' ').trim();
}

/** 只认 shell 工具；read / grep / edit 不参与 */
export function classify(name, args) {
  if (name !== 'pwsh' && name !== 'bash') return null;
  const a = args || {};
  const command = norm(a.command || a.cmd);
  if (!command) return null;
  return { kind: 'shell', command: command, lower: command.toLowerCase() };
}

/** 递归 / 强制删除：只认带 -Recurse / -Force / /s / /q / -rf 的删除命令 */
export function isDestructiveDelete(c) {
  const del = /(^|[|;&\s])(remove-item|rm|rd|rmdir|del)\b/.test(c);
  if (!del) return false;
  return /(-recurse|-force|\/s\b|\/q\b|\s-[rRf]{1,2}\b)/.test(c);
}

/** 系统级路径：盘符根 / Windows / Program Files / ProgramData / 用户主目录本身 / POSIX 根
 *  判据是「删掉它整台机器就完了」，普通项目目录（D:\codeData\...）不在内。 */
export function hasSystemPath(c) {
  if (/[a-z]:\\(windows|program files( \(x86\))?|programdata)\b/.test(c)) return true;
  if (/[a-z]:\\?(\s|$|["'])/.test(c)) return true;                        // C:\ 或 "C:\" 结尾
  if (/[a-z]:\\users\\[^\\\s"']+\\?(\s|$|["'])/.test(c)) return true;     // C:\Users\名 整个主目录
  if (/(^|\s)(\/|\/\*|\/etc|\/usr|\/bin|\/var|\/boot)(\s|$)/.test(c)) return true; // POSIX 根
  if (/(%userprofile%|%systemroot%|%programfiles%|~)\s*$/.test(c)) return true;
  return false;
}

// ---------- 规则表：命中即 deny ----------
// 每条 test 只吃小写、已折叠空白的命令串。
const RULES = [
  {
    id: 'disk-format',
    why: '格式化 / 分区 / 清盘不可逆，数据恢复不了',
    test: (c) => /\b(format-volume|clear-disk|initialize-disk|diskpart)\b/.test(c) || /\bformat\s+[a-z]:/.test(c),
  },
  {
    id: 'wipe-free-space',
    why: '擦除空闲空间后磁盘内容无法取证恢复',
    test: (c) => /\bcipher\s+\/w\b/.test(c),
  },
  {
    id: 'posix-root-wipe',
    why: '对根目录递归删除 / 改权限等于毁掉系统',
    test: (c) => /\b(rm|chmod|chown)\b[^|;&]*\s-[rRf]+\s+\/(\s|\*|$)/.test(c),
  },
  {
    id: 'delete-system-path',
    why: '递归删除系统目录 / 盘符根 / 用户主目录会毁掉整台机器',
    test: (c) => isDestructiveDelete(c) && hasSystemPath(c),
  },
  {
    id: 'git-force-push',
    why: '强推会覆盖远端历史，已推送的内容找不回来（本仓明令禁止）',
    test: (c) => /\bgit\s+push\b/.test(c) && /(--force\b|\s-f\b|--force-with-lease)/.test(c),
  },
  {
    id: 'git-clean-all',
    why: 'git clean -fdx 删掉所有未跟踪文件，不进回收站',
    // 只认带 force 的（-f / -fdx / -xdf）；`git clean -nd` 是预演、不删，必须放行
    test: (c) => /\bgit\s+clean\b/.test(c) && /(^|\s)-[a-z]*f[a-z]*(\s|$)/.test(c),
  },
  {
    id: 'power-off',
    why: '关机 / 重启会打断正在跑的任务和未落盘的写入',
    test: (c) => /\b(shutdown|restart-computer|stop-computer)\b/.test(c),
  },
  {
    id: 'boot-config',
    why: '改启动配置可能导致机器起不来',
    test: (c) => /\bbcdedit\b[^|;&]*\/(set|delete|import|export|copy|create|default|timeout)\b/.test(c),
  },
  {
    id: 'registry-system',
    why: '删系统注册表项会影响整机，且没有撤销',
    test: (c) => /\breg\s+delete\s+hklm/i.test(c) || /remove-item\s+hklm:/i.test(c),
  },
  {
    id: 'account-change',
    why: '删账号 / 把用户加进管理员组会改变整机权限',
    test: (c) => /\bnet\s+user\s+\S+\s+\/delete\b/.test(c)
      || /\bremove-localuser\b/.test(c)
      || /\bnet\s+localgroup\s+administrators\s+\S+\s+\/add\b/.test(c),
  },
];

/** 判定：返回 null（放行）或 {rule, level:'deny', reason, hint} */
export function decide(call) {
  if (!call) return null;
  for (const r of RULES) {
    let hit = false;
    try { hit = r.test(call.lower); } catch { hit = false; }
    if (!hit) continue;
    return {
      rule: r.id,
      level: 'deny',
      reason: '这条命令被「命令护栏」拦下：' + r.why + '。'
        + '把手动操作缩到具体路径、单步执行；确实必须做的，由用户自己在终端里完成。',
      hint: { command: String(call.command || '').slice(0, 160) },
    };
  }
  return null;
}
