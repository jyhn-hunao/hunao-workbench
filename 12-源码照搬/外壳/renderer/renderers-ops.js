// 渲染分区 · ops（从 renderers.js 拆出 · 2026-11-27 · M2）
//
// 本组面板：dash · shell · log · combo · ctl · reserved · wb-cards · app-window
// 为什么按领域一个文件：renderers.js 已 2.9 万行，改一个面板就是一整文件 diff；
//   同领域的面板一起改、一起 review、一起回滚，比一个类型一个碎文件好找。
//
// ⚠ 本文件**不声明** var renderers = {}（那是 renderers.js 的活），只往上面挂 type；
// ⚠ 顶层声明一律 function，不用 const/let —— ⟳ 会带时间戳重复加载本文件，重复声明会直接报错；
// ⚠ 加载顺序：renderers.js 在前（建对象 + 共享 helper），本文件在后（挂 type）。
// ============ dash：服务器状态（SSH 已连接 → 真实数据轮询；未连接 → oa-store 演示快照） ============
/* global animatePanelBox, el, flowFindView, oaEyeIcon, oaMaskIpHint, oaMaskText, oaMasked, oaPoll, oaSyncScenario, oaToggleMask, panelAwake, panelHead, panelMotionOff, renderers, wbWarn */
renderers.dash = (body, meta, head) => {
  oaSyncScenario(meta);   // 多公司模板：确保主进程用的是"本场景"的服务器配置
  const fallback = {
    host: 'prod-oa-01 (<内网IP>)',
    os: 'Ubuntu 22.04 LTS',
    uptime: '36 天 4 小时',
    cpu: 23, mem: 41, disk: 58,
    services: [
      { name: 'nginx', state: 'running', ok: true },
      { name: 'oa-app (gunicorn)', state: 'running', ok: true },
      { name: 'postgresql', state: 'running', ok: true },
      { name: 'redis', state: 'running', ok: true },
      { name: 'celery-worker', state: 'down', ok: false }
    ]
  };
  // 标题右侧连接徽标：🔴 实时 / 🟡 演示数据
  const badge = el('span', 'panel-sub dash-badge', '…');
  if (head) head.appendChild(badge);
  // 刷新周期小字：紧跟"实时"徽标（只显示秒数，省标题行空间）
  const refreshNote = el('span', 'stat-refresh', '20秒');
  if (head) head.appendChild(refreshNote); else body.appendChild(refreshNote);
  // 手动刷新按钮（放标题行最右）
  const dashRefresh = el('button', 'file-refresh', '🔄 刷新');
  dashRefresh.title = '立即采集服务器状态（不等自动周期）';
  dashRefresh.addEventListener('click', () => {
    dashRefresh.disabled = true;
    dashRefresh.textContent = '采集中…';
    tick(true, () => { dashRefresh.disabled = false; dashRefresh.textContent = '🔄 刷新'; });
  });
  if (head) {
    const acts = el('div', 'file-head-acts');
    acts.appendChild(dashRefresh);
    head.appendChild(acts);
  }
  // 运行时间一目了然，紧凑且保留分钟；天数很大时自动压缩防溢出：
  // 'up 1 week, 3 hours, 12 minutes' → '7天3时12分'；≥100 天 → 'N天N时'；超 1 年 → 'N年N天'
  const fmtUptime = (s) => {
    if (!s) return '--';
    const t = String(s);
    const grab = (re) => { const mm = t.match(re); return mm ? parseFloat(mm[1]) : 0; };
    const y = Math.floor(grab(/([\d.]+)\s*(?:years?|年)/));
    const mo = Math.floor(grab(/([\d.]+)\s*(?:months?|月)/));
    const d = Math.floor(grab(/([\d.]+)\s*(?:days?|天)/)) + Math.floor(grab(/([\d.]+)\s*(?:weeks?|周)/)) * 7;
    const h = Math.floor(grab(/([\d.]+)\s*(?:hours?|小时|时)/));
    let m = Math.floor(grab(/([\d.]+)\s*(?:minutes?|分钟|分)/));
    const sec = grab(/([\d.]+)\s*(?:secs?|秒)/);
    if (!y && !mo && !d && !h && !m && sec) m = Math.floor(sec / 60) || 1;
    if (y > 0) {
      const rd = mo * 30 + d;
      return rd ? y + '年' + rd + '天' : y + '年';
    }
    if (d >= 100) return d + '天' + (h ? h + '时' : '');
    if (d > 0) return d + '天' + (h ? h + '时' : '') + (m ? m + '分' : '');
    if (h > 0) return h + '时' + (m ? m + '分' : '');
    return m ? m + '分钟' : (sec ? sec + '秒' : t);
  };
  const paint = (s) => {
    body.innerHTML = '';
    const connected = !!(s && s.connected);
    badge.textContent = connected ? '🔴 实时' : '🟡 演示数据';
    badge.title = connected
      ? '已通过 SSH 连接真实服务器（每 20 秒自动刷新）'
      : '未连接真实服务器（配置 SSH 后自动切换实时）';
    // 顶部：主机 · 系统 · 端口
    const top = el('div', 'stat-top');
    const hostRaw = s.host || '未配置服务器';
    const hostEl = el('span', 'stat-host', oaMasked() ? oaMaskText(hostRaw) : hostRaw);
    const hostEye = el('button', 'stat-eye', '');
    hostEye.type = 'button';
    hostEye.innerHTML = oaEyeIcon(oaMasked());
    hostEye.title = oaMasked() ? '显示完整（当前已遮住）' : '遮住实例名/地址（录屏用）';
    hostEye.addEventListener('click', (ev) => {
      ev.stopPropagation();
      oaToggleMask(hostEye, () => { hostEl.textContent = oaMasked() ? oaMaskText(hostRaw) : hostRaw; });
    });
    top.appendChild(hostEl);
    top.appendChild(hostEye);
    top.appendChild(el('span', 'stat-os', s.os || ''));
    body.appendChild(top);
    // 指标卡片（带彩色占用进度条）
    const grid = el('div', 'stat-grid');
    const card = (label, val, pct) => {
      const c = el('div', 'stat-card');
      c.appendChild(el('div', 'stat-label', label));
      c.appendChild(el('div', 'stat-value', val));
      if (pct != null) {
        const bar = el('div', 'stat-bar');
        const fill = el('div', 'stat-bar-fill ' + (pct >= 80 ? 'hi' : pct >= 50 ? 'mid' : 'lo'));
        fill.style.width = Math.min(100, Math.max(0, pct)) + '%';
        bar.appendChild(fill);
        c.appendChild(bar);
      }
      return c;
    };
    grid.appendChild(card('CPU', (s.cpu != null ? s.cpu : '--') + '%', s.cpu));
    grid.appendChild(card('内存', (s.mem != null ? s.mem : '--') + '%', s.mem));
    grid.appendChild(card('磁盘', (s.disk != null ? s.disk : '--') + '%', s.disk));
    grid.appendChild(card('运行时间', fmtUptime(s.uptime)));
    body.appendChild(grid);
    // 服务状态
    const list = el('div', 'svc-list');
    (s.services || []).forEach(svc => {
      const row = el('div', 'svc-row');
      row.appendChild(el('span', 'svc-name', svc.name));
      row.appendChild(el('span', 'tag ' + (svc.ok ? 'ok' : 'err'), svc.state || (svc.ok ? 'running' : 'down')));
      list.appendChild(row);
    });
    body.appendChild(list);
    // 端口放内容最底部：录屏时不滚到底就看不到（2026-09-27 用户要求）
    if (connected && Array.isArray(s.ports) && s.ports.length) {
      body.appendChild(el('div', 'stat-foot', '端口 ' + s.ports.join(' · ')));
    }
    refreshNote.textContent = connected ? '20秒' : '';
  };
  const K = window.app && window.app.oa;
  if (!K) { paint(fallback); return; }
  let disposed = false;
  const tick = (force, done) => {
    K.status(force).then(s => { if (!disposed) paint(s || fallback); if (done) done(); })
      .catch(() => { if (!disposed) paint(fallback); if (done) done(); });
  };
  tick(false);
  // 自动轮询 20s（主进程 15s TTL 去重）；窗口不可见时暂停，回来自动补一次
  const stopPoll = oaPoll(20000, () => tick(false));
  // 场景隔离：切走场景后停止轮询
  return () => { disposed = true; stopPoll(); };
};

// ============ shell：终端 / Python 数据脚本 ============
renderers.shell = (body, meta, head) => {
  oaSyncScenario(meta);
  // Python 数据脚本模式（股票场景 mk-script）：运行真实 akshare/baostock 脚本
  if (meta && meta.mode === 'python') return renderPythonShell(body);

  // 默认：OA 运维终端（命令经 oa:shell:exec 记录并返回结果；SSH 已连接则真实执行）
  const K = window.app && window.app.oa;
  // 连接状态提示：放在标题行（SSH 终端 之后），不占内容区
  const hint = el('div', 'term-hint', '🔌 检测连接状态…');
  const setHint = (raw) => {
    hint.dataset.raw = raw;
    hint.textContent = oaMasked() ? oaMaskIpHint(raw) : raw;
  };
  if (head) head.appendChild(hint); else body.appendChild(hint);
  // 眼睛：一键遮住标题里的主机地址（录屏用）
  const shellEye = el('button', 'stat-eye', '');
  shellEye.type = 'button';
  shellEye.innerHTML = oaEyeIcon(oaMasked());
  shellEye.title = oaMasked() ? '显示完整（当前已遮住）' : '遮住实例名/地址（录屏用）';
  shellEye.addEventListener('click', (ev) => {
    ev.stopPropagation();
    oaToggleMask(shellEye, () => { hint.textContent = oaMasked() ? oaMaskIpHint(hint.dataset.raw || '') : (hint.dataset.raw || ''); });
  });
  if (head) head.appendChild(shellEye); else body.appendChild(shellEye);
  if (K) {
    K.ssh.status().then(r => {
      if (r && r.ready) {
        setHint('🔌 已连接 ' + ((r.user || '') + '@' + (r.host || '') + (r.port ? ':' + r.port : '')) + ' · 命令将真实执行');
      } else if (r && r.host) {
        setHint('🔌 服务器 ' + r.host + ' 已配置，但未设密码（环境变量 SSH_PASS 或配置 ssh.credential）· 演示模式');
      } else {
        setHint('🔌 未配置服务器 · 演示模式');
      }
    }).catch(() => { setHint('🔌 连接状态未知'); });
  } else {
    setHint('🔌 演示模式');
  }

  const term = el('div', 'term');
  // 真实终端：不再写死假输出，只留一行状态提示（内容始终滚到最底部，随时可输入）
  term.appendChild(el('div', 'term-line term-welcome', '输入命令后回车执行（已连接则在服务器真实执行）'));
  const inputWrap = el('div', 'term-line term-input');
  inputWrap.appendChild(el('span', 'term-prompt', 'root@prod-oa-01:~$ '));
  const input = document.createElement('input');
  input.className = 'term-field';
  input.placeholder = '输入命令（SSH 已连接则真实执行）…';
  inputWrap.appendChild(input);
  term.appendChild(inputWrap);
  // 手动输入与助手注入共用同一执行路径（保证终端可见、操作日志可查）
  let shellBusy = false;
  let agentTimer = null;   // 助手命令轮询（2s），场景切换时清理
  const execAndShow = (cmd, mark, done) => {
    if (shellBusy || !cmd) return;
    shellBusy = true;
    term.insertBefore(el('div', 'term-line' + (mark ? ' agent' : ''), (mark ? '🤖 助手$ ' : '') + cmd), inputWrap);
    input.value = '';
    const finish = (r) => { shellBusy = false; if (done) done(r); };
    if (K) {
      K.shell.exec(cmd).then(r => {
        const out = (r && r.ok) ? (r.out || '') : ('执行失败: ' + ((r && r.err) || '未知错误'));
        String(out).split('\n').forEach(l => {
          if (l.trim()) term.insertBefore(el('div', 'term-line', l), inputWrap);
        });
        term.scrollTop = term.scrollHeight;
        finish(r);
      }).catch(() => {
        term.insertBefore(el('div', 'term-line', '（本地助手不可用，命令未执行）'), inputWrap);
        term.scrollTop = term.scrollHeight;
        finish({ ok: false, err: '本地助手不可用' });
      });
    } else {
      finish({ ok: false, err: '本地助手不可用' });
    }
    term.scrollTop = term.scrollHeight;
  };
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && input.value.trim()) execAndShow(input.value.trim(), false, null);
  });
  // 助手命令通道：轮询 inbox，拾取后以 🤖 标记执行并回写结果
  const KA = K && K.agent;
  if (KA) {
    const pollAgent = () => {
      if (shellBusy) return;
      if (!panelAwake(body)) return;   // 隐藏场景 / 窗口不可见时不打 IPC（400ms 一次最容易被后台场景白白烧掉）
      KA.dequeue().then(q => {
        if (!q || !q.cmd) return;
        execAndShow(q.cmd, true, (r) => {
          KA.ack({ seq: q.seq, ok: !!(r && r.ok), out: (r && r.out) || '', err: (r && r.err) || '' });
        });
      }).catch(() => { });
    };
    agentTimer = setInterval(pollAgent, 400);   // 2026-10-19 宿主：「工作好久才亮」⇒ 2000 → 400ms（上界 0.4s，仍远高于派单的 200ms 下限）
    pollAgent();
  }
  body.appendChild(term);
  // ★ 开面板/输出后都滚到最底部，保证输入行始终可见
  const toBottom = () => { try { term.scrollTop = term.scrollHeight; } catch (e) { wbWarn(e) } };
  toBottom();
  setTimeout(toBottom, 50);
  setTimeout(toBottom, 300);
  input.addEventListener('focus', toBottom);
  // 场景切换清理：停止助手命令轮询（避免切走后仍每 2s 打 IPC）
  return () => { if (agentTimer) clearInterval(agentTimer); };
};

// ---- Python 数据脚本运行器（真实执行 akshare / baostock）----
function renderPythonShell(body) {
  const K = window.app.stock;

  // 内置实用脚本（A股为主，美股为辅）
  const SCRIPTS = {
    '自选实时行情 (A股)': `
# -*- coding: utf-8 -*-
import sys, io
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
from contextlib import redirect_stdout, redirect_stderr
import os
os.environ['TQDM_DISABLE'] = '1'
import akshare as ak
with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
    df = ak.stock_zh_a_spot()
cols = ['代码','名称','最新价','涨跌幅','涨跌额','成交量','成交额']
df = df[cols].head(20)
print(df.to_string(index=False))
`,
    '我的自选股行情': `
# -*- coding: utf-8 -*-
import sys, io
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
from contextlib import redirect_stdout, redirect_stderr
import os
os.environ['TQDM_DISABLE'] = '1'
import akshare as ak
with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
    df = ak.stock_zh_a_spot()
df = df.set_index('代码')
for code in ['600519','300750','002594','688981','600036']:
    if code in df.index:
        r = df.loc[code]
        print(f"{r['名称']} {code} 最新 {r['最新价']} 涨跌 {r['涨跌幅']}%")
`,
    '个股日K (baostock)': `
# -*- coding: utf-8 -*-
import sys, io
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
import baostock as bs
lg = bs.login()
rs = bs.query_history_k_data_plus('sh.600519',
    'date,code,open,high,low,close,volume',
    start_date='2025-08-01', end_date='2025-09-06',
    frequency='d', adjustflag='2')
rows = []
while rs.error_code == '0' and rs.next():
    rows.append(rs.get_row_data())
print(f"贵州茅台 近 {len(rows)} 根日K：")
for r in rows[-5:]:
    print(' '.join(r))
bs.logout()
`,
    '大盘指数': `
# -*- coding: utf-8 -*-
import sys, io
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
# 屏蔽 tqdm 进度条噪音
from contextlib import redirect_stderr, redirect_stdout
import os
os.environ['TQDM_DISABLE'] = '1'
import akshare as ak
with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
    df = ak.stock_zh_index_spot_sina()
for code in ['sh000001','sz399001','sz399006']:
    r = df[df['代码']==code]
    if len(r):
        x = r.iloc[0]
        print(f"{x['名称']} {x['最新价']} {x['涨跌幅']}%")
`
  };

  // 顶部：脚本选择按钮
  const bar = el('div', 'py-bar');
  Object.keys(SCRIPTS).forEach(name => {
    const b = el('button', 'py-btn', name);
    b.addEventListener('click', async () => {
      bar.querySelectorAll('.py-btn').forEach(x => x.classList.remove('on'));
      b.classList.add('on');
      await run(SCRIPTS[name]);
    });
    bar.appendChild(b);
  });
  body.appendChild(bar);

  // 输出区
  const out = el('div', 'py-out');
  out.appendChild(el('div', 'py-line dim', '选择上方脚本运行真实 Python 数据源（akshare / baostock）。A股为主。'));
  body.appendChild(out);

  const run = async (script) => {
    out.innerHTML = '';
    out.appendChild(el('div', 'py-line dim', '⏳ 运行中…'));
    try {
      const r = await K.script.run(script);
      out.innerHTML = '';
      if (r.out) {
        r.out.split('\n').forEach(l => {
          if (l.trim()) out.appendChild(el('div', 'py-line', l));
        });
      }
      if (r.err) {
        r.err.split('\n').forEach(l => {
          if (l.trim()) out.appendChild(el('div', 'py-line err', l));
        });
      }
      if (!r.out && !r.err) out.appendChild(el('div', 'py-line dim', '(无输出)'));
    } catch (e) {
      out.appendChild(el('div', 'py-line err', '执行失败: ' + e.message));
    }
  };
}

// ============ log：真实日志（pm2 后端 / nginx / mysql，SSH 已连接则实时抓取；否则操作日志） ============
renderers.log = (body, meta, head) => {
  oaSyncScenario(meta);
  const K = window.app && window.app.oa;
  const FALLBACK = [
    ['10:23:11', 'info', '服务 oa-app 健康检查通过 (200 OK)'],
    ['10:22:47', 'info', 'nginx reload 完成'],
    ['10:22:40', 'warn', 'celery-worker 心跳超时，正在重启'],
    ['10:20:05', 'info', '部署 release-2025.09.06 成功'],
    ['10:18:32', 'info', 'git pull origin master (3 files changed)'],
    ['10:15:00', 'err', '<内网IP> 连续 3 次登录失败（已锁定）'],
    ['10:12:19', 'info', '备份 /data/postgres 完成 (1.2GB)']
  ];
  body.classList.add('log-panel');
  const SOURCES = [
    ['backend', '后端'], ['nginx', '站点访问'], ['nginx-error', '站点错误'], ['mysql', 'MySQL']
  ];

  const hint = el('div', 'term-hint', '…');
  if (head) head.appendChild(hint); else body.appendChild(hint);
  const tabs = el('div', 'log-tabs');
  body.appendChild(tabs);
  const view = el('div', 'log-view');
  body.appendChild(view);

  let active = 'backend';
  let connected = false;
  let last = {};
  let disposed = false;
  let tabBtns = {};

  const paintOpLog = (rows) => {
    view.innerHTML = '';
    (rows || []).forEach(([t, lv, msg]) => {
      const line = el('div', 'log-line');
      line.appendChild(el('span', 'log-time', t));
      line.appendChild(el('span', 'log-lv ' + lv, lv));
      line.appendChild(el('span', 'log-msg', msg));
      view.appendChild(line);
    });
  };
  // 真实日志行：尽力提取时间前缀（pm2 ISO / nginx [bracket]），其余原样显示
  const splitLine = (l) => {
    const s = String(l);
    let t = '', rest = s;
    let m = s.match(/^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z?)\s*(.*)$/);
    if (m) { t = (m[1] || '').slice(5, 16); rest = m[2] || ''; }
    else {
      m = s.match(/^\[([^\]]+)\]\s*(.*)$/);
      if (m) { t = (m[1] || '').replace(/^(\d{2}\/[A-Za-z]{3}\/\d{4}:\d{2}:\d{2}:\d{2}).*/, '$1'); rest = m[2] || ''; }
    }
    return [t, rest];
  };
  const paintCurrent = () => {
    if (!connected) return;
    const lines = last[active] || [];
    view.innerHTML = '';
    if (!lines.length) {
      view.appendChild(el('div', 'log-empty', '（该来源暂无日志）'));
      return;
    }
    // 最新在最上：tail 是旧→新，反转后新→旧，并滚到顶部
    [...lines].reverse().forEach(l => {
      const [t, rest] = splitLine(l);
      const line = el('div', 'log-line real');
      line.appendChild(el('span', 'log-time', t));
      line.appendChild(el('span', 'log-msg', rest || l));
      view.appendChild(line);
    });
    view.scrollTop = 0;
  };
  const ensureTabs = () => {
    tabs.innerHTML = '';
    tabBtns = {};
    SOURCES.forEach(([key, label]) => {
      const has = !!(last[key] && last[key].length);
      const b = el('button', 'log-tab' + (key === active ? ' on' : '') + (has ? '' : ' empty'), label + (has ? '' : ' ·空'));
      b.addEventListener('click', () => { active = key; paintCurrent(); ensureTabs(); });
      tabBtns[key] = b;
      tabs.appendChild(b);
    });
  };
  const fetchReal = (force) => {
    if (!K || !K.logsReal) return;
    K.logsReal(['backend', 'nginx', 'nginx-error', 'mysql'], 100, !!force).then(r => {
      if (disposed) return;
      if (r && r.ok) {
        connected = true;
        last = r.sources || {};
        const now = new Date();
        const p2 = n => String(n).padStart(2, '0');
        hint.textContent = '10秒 · 采集于 ' + p2(now.getHours()) + ':' + p2(now.getMinutes()) + ':' + p2(now.getSeconds());
        ensureTabs();
        paintCurrent();
      } else if (r && r.demo) {
        connected = false;
        hint.textContent = '🟡 未连接服务器 · 显示本地操作记录';
        paintOpLog([...(r.rows || [])].reverse().map(x => [(x.ts || '').slice(11), x.level, x.msg]));
      } else {
        hint.textContent = '⚠️ ' + ((r && r.err) || '日志获取失败');
      }
    }).catch(() => { hint.textContent = '⚠️ 日志获取失败'; });
  };

  if (!K) { hint.textContent = '演示模式'; paintOpLog(FALLBACK); return; }
  fetchReal();
  // 日志 10s 轮询（主进程 8s TTL 去重）；不可见暂停
  const stopPoll = oaPoll(10000, () => { if (!disposed) fetchReal(false); });
  // 标题行「立即刷新」按钮（强制穿透缓存）
  const logRefresh = el('button', 'file-refresh', '🔄 刷新');
  logRefresh.title = '立即抓取最新日志（不等自动周期）';
  logRefresh.addEventListener('click', () => {
    logRefresh.disabled = true;
    logRefresh.textContent = '抓取中…';
    Promise.resolve(fetchReal(true)).then(() => { logRefresh.disabled = false; logRefresh.textContent = '🔄 刷新'; });
  });
  if (head) {
    const acts = el('div', 'file-head-acts');
    acts.appendChild(logRefresh);
    head.appendChild(acts);
  }
  return () => { disposed = true; stopPoll(); };
};

// ============ combo：组合窗（多个子面板合成一个窗口 + 顶栏切预览，交叉淡入淡出）============
// 谁要它：<客户> OA 运维场景（用户 2026-09-27 提的）——「SSH 终端 / 云端文件 / 操作日志」原本是**三个独立面板**，
//   三块之间横着 #grid 的 10px 行列缝（用户抱怨的"连接处留黑"就是它，缝里露的是 --bg 近黑底色）。
//   合成一个面板 ⇒ 一个窗口、一条黑缝都没有；顶栏正中一个按钮在「工位区」和「预览区」之间"丝滑切换"。
// 场景 json 面板字段（都在 meta 上）：
//   meta.subPanels          [{id,title,type,...}] 子面板数组；id/title/type 必给，其余字段**原样**透传给子渲染器
//   meta.previewPanelId     预览子面板 id（默认 meta.id + '-view'）；也是别的面板递给它的地址（场景 json 的 viewPanel）
//   meta.previewQuickLinks  选填，原样透传给 view 的 quickLinks
// 状态记忆：localStorage['app.combo.' + meta.id] = 'stage' | 'view'（默认 stage = 工位区）
//
// 六条硬约束（每条都对应一个踩过的坑）：
//   ① 子面板 id **原样透传**：embed / harness 的 localStorage 分区都认面板 id（persist:embed-<id> 等），
//      改了 = 丢登录态 / 丢绑定；所以这里只 Object.assign({}, sub, {scenario}) 补一个场景标记，不碰 id。
//   ② 每个 slot **自己造一个细条 header** 交给子渲染器：三个都塞面板自己的 head 的话，三家的
//      「连接状态 / 刷新 / 眼睛」按钮会全挤进同一个标题栏里。
//      ⚠ renderers.view 只收 (body, meta) 两个参数 —— 别给它第三个。
//   ③ 子渲染器返回的 cleanup **全部收集**，组合窗销毁时依次调用（不收集 = SSH 助手轮询、日志 10s 轮询泄漏）。
//   ④ 切换**只动 opacity / transform**（交叉淡入淡出），全程不碰 width/height/display/flex：
//      动画期间改尺寸会让 shell/view 里的内容逐帧重排而"抖"（技能 gui-workbench reference/布局与展开.md §二），
//      而且组合窗的格子一动，用户要的"场景稳定"（其它面板一格不动）就没了。
//      隐藏层用 opacity:0 + pointer-events:none（**不是 display:none**）：① 终端/webview 的尺寸测量不失真
//      ② 层还留在流里 ⇒ SSH 会话、滚动位置、日志后台照跑。
//   ⑤ 预览区**懒挂载**：第一次要它才渲染 view；挂上 → 等一帧 → 再淡入（第一帧不闪）。
//   ⑥ 预览层全程 transform:none（见 styles.css 同段注释）：view 里可能出现 <webview>（PDF / HTML），
//      而 guest view 对**祖先 transform** 跟随不稳（同一份 reference 里踩过），所以位移只给工位层。
// combo 工位区的**迷你网格排格**：语义与工作台 #grid 完全一致 ——
//   col/row = **起始格**（1 起算；不写就自动排）、w/h = **跨格**（缺省各算 1）。
// 返回 { cols, rows, at:[{col,row,w,h}] }，at 与传入的 subs 一一对应，直接喂给 grid-column / grid-row。
// 通用：1×2 / 2×2 / N 列都行，本场景（SSH 1×1 + 云端文件 1×1 + 日志 2×1）算出来就是 2 列 2 行。
// 三条规矩：
//   ① 列数 = max(最宽的格子, 显式 col 撑出来的列, ceil(sqrt(总格数)))：
//      最宽的格子永远放得下（这条是硬底线）；ceil(sqrt()) 只兜"全是 1×1"的情况 ——
//      两个 1×1 该并排两列，而不是叠成一竖列（不然 form 上永远排不出 1×2 的并排布局）。
//   ② 排格 = 行主序（左→右、上→下）找**第一个放得下**的空位（等价 #grid 的稀疏首适配自动流）；
//      有显式 col/row 的按坐标原样放，只给一半（只写 col 或只写 row）的就在那一列/那一行里找空位。
//   ③ 排完把右侧、底部**整列整行空着**的部分裁掉（单个 w:1 的格子不会白占半幅宽）。
// 为什么不是把 w/h 当装饰：用户原来的排法就是这三个数字说的（第一行两块并排、第二行日志通栏），
// 之前"flex 等高均分"把三格排成了三等分竖条 —— 用户截图里判定为「排列错了」。
function planComboGrid(subs) {
  const span = (v) => { const n = Math.floor(Number(v)); return n > 0 ? n : 1; };   // 缺省各算 1
  const items = subs.map((sub) => ({
    w: span(sub.w), h: span(sub.h),
    hasCol: Number(sub.col) > 0, hasRow: Number(sub.row) > 0,
    col: span(sub.col), row: span(sub.row)
  }));
  let cells = 0, widest = 1;
  items.forEach((it) => {
    cells += it.w * it.h;
    widest = Math.max(widest, it.w, it.hasCol ? it.col + it.w - 1 : 1);
  });
  const cols = Math.max(widest, Math.ceil(Math.sqrt(cells)) || 1);
  const occ = Object.create(null);
  const mark = (c, r, w, h, v) => {
    for (let rr = r; rr < r + h; rr++) for (let cc = c; cc < c + w; cc++) occ[rr + ',' + cc] = v;
  };
  const free = (c, r, w, h) => {
    if (c < 1 || c + w - 1 > cols) return false;
    for (let rr = r; rr < r + h; rr++) for (let cc = c; cc < c + w; cc++) if (occ[rr + ',' + cc]) return false;
    return true;
  };
  const at = [];
  let maxRow = 1;
  items.forEach((it) => {
    let spot = null;
    if (it.hasCol && it.hasRow) spot = { col: it.col, row: it.row };          // 显式坐标：原样用
    else {
      // 上限 = 已占行 + 自己高度：cols ≥ w 保证第 1 列永远放得下，所以一定找得到，循环必然终止
      for (let r = it.hasRow ? it.row : 1; r <= maxRow + it.h && !spot; r++) {
        for (let c = it.hasCol ? it.col : 1; c + it.w - 1 <= cols; c++) {
          if (free(c, r, it.w, it.h)) { spot = { col: c, row: r }; break; }
        }
      }
      if (!spot) spot = { col: it.hasCol ? it.col : 1, row: it.hasRow ? it.row : 1 };   // 理论上到不了这儿
    }
    mark(spot.col, spot.row, it.w, it.h, 1);
    maxRow = Math.max(maxRow, spot.row + it.h - 1);
    at.push({ col: spot.col, row: spot.row, w: it.w, h: it.h });
  });
  let usedCols = 1, usedRows = 1;
  at.forEach((p) => {
    usedCols = Math.max(usedCols, p.col + p.w - 1);
    usedRows = Math.max(usedRows, p.row + p.h - 1);
  });
  return { cols: usedCols, rows: usedRows, at: at };
}

renderers.combo = (body, meta, head) => {
  body.classList.add('combo-body');
  const subs = (Array.isArray(meta.subPanels) ? meta.subPanels : []).filter((s) => s && s.id && s.type);
  const viewId = String(meta.previewPanelId || ((meta.id || 'combo') + '-view'));
  const stateKey = 'app.combo.' + String(meta.id || 'combo');

  // ---- DOM：一个**尺寸全程不变**的盒子 + 两层（工位区 / 预览区），两层都是 position:absolute; inset:0 ----
  const wrap = el('div', 'combo-wrap');
  const stage = el('div', 'combo-stage combo-layer');
  // 预览层复用一个 .panel-body 的尺寸规则（view 自己会再加 .view-panel）——不重写任何预览能力
  const viewEl = el('div', 'panel-body combo-view combo-layer');
  wrap.appendChild(stage);
  wrap.appendChild(viewEl);
  body.appendChild(wrap);

  const cleanups = [];        // 子渲染器 + 预览的 cleanup
  let disposed = false;
  let mode = '';              // '' 未定 | 'stage' 工位区 | 'view' 预览区
  let viewMounted = false;
  let viewApi = null;
  let fadeTimer = null, mountTimer = null, bootTimer = null;
  let btn = null;

  const setLayer = (elm, on) => {
    if (!elm) return;
    if (on) { elm.classList.remove('combo-off'); elm.removeAttribute('aria-hidden'); }
    else { elm.classList.add('combo-off'); elm.setAttribute('aria-hidden', 'true'); }
  };

  // ---- 工位区：按 subPanels 的 w/h 排出来的**迷你网格**（gap:0 = 零黑缝；行列都 1fr = 各占一半）----
  //   列数/行数是算出来的，写在内联 grid-template-* 上；slot 用 grid-column/grid-row 落到"起始格 + 跨格"。
  //   本场景 oa-ops：SSH(1×1) 云端文件(1×1) 日志(2×1) ⇒ 2 列 2 行 —— 第一行两块并排各半，第二行日志通栏。
  const plan = planComboGrid(subs);
  stage.style.gridTemplateColumns = 'repeat(' + plan.cols + ', minmax(0, 1fr))';
  stage.style.gridTemplateRows = 'repeat(' + plan.rows + ', minmax(0, 1fr))';
  subs.forEach((sub, si) => {
    const slot = el('div', 'combo-slot');
    const g = plan.at[si] || { col: 1, row: 1, w: 1, h: 1 };
    slot.style.gridColumn = g.col + ' / span ' + g.w;
    slot.style.gridRow = g.row + ' / span ' + g.h;
    // 分隔线按**真实格位**加（第 2 行起上边线、第 2 列起左边线）：1px 极淡，不是空隙
    if (g.row > 1) slot.classList.add('combo-slot-sep-t');
    if (g.col > 1) slot.classList.add('combo-slot-sep-l');
    slot.dataset.pid = sub.id;      // 定位用：这块是谁（id 就是原来那个，没改）
    const sh = panelHead(sub.title || sub.id, sub.sub || '');
    sh.classList.add('combo-slot-head');
    const sb = el('div', 'panel-body combo-slot-body');
    slot.appendChild(sh);
    slot.appendChild(sb);
    stage.appendChild(slot);
    const fn = renderers[sub.type];
    if (typeof fn !== 'function') { sb.appendChild(el('div', 'stat-sub', '未知子面板类型: ' + sub.type)); return; }
    try {
      const subMeta = Object.assign({}, sub, { scenario: meta.scenario });   // id/title/type 原样，只补场景标记
      const ret = (sub.type === 'view') ? fn(sb, subMeta) : fn(sb, subMeta, sh);
      if (typeof ret === 'function') cleanups.push(ret);
    } catch (err) {
      // 一个子面板挂了不能拖垮整个组合窗：其余格子照常可用，错误就写在这一格里
      sb.appendChild(el('div', 'stat-sub', '子面板渲染失败: ' + ((err && err.message) || err)));
    }
  });

  // ---- 预览代理：view 是**懒挂载**的，但「本地文件」单击就要往这儿递文件 ----
  //   别的面板靠 window.__kunViews[预览id]（renderers['file'] 的 viewPanel / flowFindView）找预览面板，
  //   懒挂载的话第一次点文件时 view 还没注册 ⇒ 点了没反应。所以先注册一个**只转发**的代理占住这个 id：
  //   真被用到时它顺手把 view 挂上、切到预览，再转给真的 API（md 源码视图 / 图片滚轮缩放全是 view 自己的，这里不复制）。
  const proxy = {
    pid: viewId,
    __comboProxy: true,
    current: () => (viewApi ? viewApi.current() : { kind: 'empty', path: '', url: '', title: '', dirty: false }),
    show: (o) => { applyMode('view', true); if (viewApi) viewApi.show(o || {}); },
    clear: () => { if (viewApi) viewApi.clear(); }
  };
  try { window.__kunViews = window.__kunViews || {}; window.__kunViews[viewId] = proxy; } catch (e) { wbWarn(e) }

  function ensureView() {
    if (viewMounted || disposed) return false;
    viewMounted = true;
    // 挂载时这层已经是 inset:0 的整块盒子（wrap 的尺寸全程不变）⇒ view 量到的就是真实宽高
    try {
      const ret = renderers.view(viewEl, {
        id: viewId, type: 'view', title: '预览',
        quickLinks: meta.previewQuickLinks || [], scenario: meta.scenario
      });
      if (typeof ret === 'function') cleanups.push(ret);
    } catch (err) {
      viewEl.appendChild(el('div', 'stat-sub', '预览面板渲染失败: ' + ((err && err.message) || err)));
    }
    const reg = (window.__kunViews && window.__kunViews[viewId]) || null;
    viewApi = (reg && reg !== proxy) ? reg : null;   // view 没注册成功（报错）⇒ 别把代理当 API，否则无限递归
    return true;
  }

  // 交叉淡入淡出：只改 .combo-off 这一个类 ⇒ CSS 里只有 opacity + transform，**没有任何尺寸属性**。
  // 尺寸刷新：盒子尺寸全程没变，"补一次 resize"是给终端/预览贴合留的保险（幂等、极便宜）。
  function fadeTo(next) {
    const showEl = next === 'view' ? viewEl : stage;
    const hideEl = next === 'view' ? stage : viewEl;
    if (!panelMotionOff()) {
      showEl.classList.add('combo-off');
      void showEl.offsetWidth;   // 强制回流：让"起始帧"先落地，再撤类过渡才会跑（同 animatePanelBox 手法）
    }
    setLayer(hideEl, false);
    setLayer(showEl, true);
    if (fadeTimer) clearTimeout(fadeTimer);
    fadeTimer = setTimeout(() => {
      fadeTimer = null;
      if (disposed) return;
      try { window.dispatchEvent(new Event('resize')); } catch (e) { wbWarn(e) }
    }, 0);
  }

  function applyMode(next, persist) {
    if (disposed || next === mode) return;   // 幂等：反复点按钮 / 重复递文件都不会再叠一次动画或监听器
    const first = !mode;
    mode = next;
    if (next === 'view') {
      const justMounted = ensureView();
      if (justMounted && !panelMotionOff()) {
        // 懒挂载：这层这会儿还是隐藏的，先让 view 把内容铺好，**下一帧**再淡入（避免第一帧闪）
        if (mountTimer) clearTimeout(mountTimer);
        mountTimer = setTimeout(() => {
          mountTimer = null;
          if (!disposed && mode === 'view') fadeTo('view');
        }, 0);
      } else fadeTo('view');
    } else if (first) {
      setLayer(stage, true); setLayer(viewEl, false);   // 开场默认工位：首帧不淡入（一进场景别先闪一次）
    } else fadeTo('stage');
    if (btn) {
      btn.textContent = mode === 'view' ? '🖥 工位' : '⧉ 预览';
      btn.title = mode === 'view'
        ? '切回工位区（SSH 终端 / 云端文件 / 操作日志 —— 一直在后台跑着）'
        : '切到预览区（md / txt / 图片 / 视频；图片可滚轮缩放）';
    }
    if (persist) { try { localStorage.setItem(stateKey, mode); } catch (e) { wbWarn(e) } }
  }

  // ---- 顶栏正中的切换按钮（绝对定位居中，不动标题栏的 flex 布局）----
  btn = el('button', 'combo-switch', '⧉ 预览');
  btn.type = 'button';
  btn.title = '切到预览区（md / txt / 图片 / 视频；图片可滚轮缩放）';
  const onSwitch = (ev) => {
    ev.preventDefault(); ev.stopPropagation();
    applyMode(mode === 'view' ? 'stage' : 'view', true);
  };
  btn.addEventListener('click', onSwitch);
  if (head && head.appendChild) head.appendChild(btn);

  // ---- 开场：默认工位；记忆里是预览就等一帧再切（那时面板已挂进 #grid，view 才量得到真实宽高）----
  setLayer(stage, true);
  setLayer(viewEl, false);
  let start = 'stage';
  try { if (localStorage.getItem(stateKey) === 'view') start = 'view'; } catch (e) { start = 'stage'; }
  if (start === 'view') bootTimer = setTimeout(() => { bootTimer = null; if (!disposed) applyMode('view', false); }, 0);
  else applyMode('stage', false);

  return () => {
    disposed = true;
    if (fadeTimer) clearTimeout(fadeTimer);
    if (mountTimer) clearTimeout(mountTimer);
    if (bootTimer) clearTimeout(bootTimer);
    fadeTimer = mountTimer = bootTimer = null;
    if (btn) btn.removeEventListener('click', onSwitch);
    // 子渲染器 + 预览的 cleanup **全部**依次调用（一个抛错不影响后面）
    for (let i = 0; i < cleanups.length; i++) { try { cleanups[i](); } catch (e) { wbWarn(e) } }
    cleanups.length = 0;
    try { if (window.__kunViews && window.__kunViews[viewId] === proxy) delete window.__kunViews[viewId]; } catch (e) { wbWarn(e) }
  };
};

// ============ ctl：一键操作 ============
renderers.ctl = (body) => {
  const actions = [
    { name: '重启 oa-app', desc: 'systemctl restart oa-app' },
    { name: '重载 nginx', desc: 'nginx -s reload' },
    { name: '拉取最新代码', desc: 'git pull origin master' },
    { name: '执行数据库备份', desc: 'pg_dump → /data/backups' },
    { name: '清理日志 (>7d)', desc: 'logrotate -f /etc/logrotate.d/oa' }
  ];
  const list = el('div', 'act-list');
  actions.forEach(a => {
    const b = el('button', 'act-btn', a.name);
    b.title = a.desc;
    b.addEventListener('click', () => {
      b.classList.add('spinning');
      setTimeout(() => {
        b.classList.remove('spinning');
        b.textContent = '✓ ' + a.name;
        setTimeout(() => (b.textContent = a.name), 1200);
      }, 900);
    });
    list.appendChild(b);
  });
  body.appendChild(list);
  body.appendChild(el('div', 'stat-sub', '演示模式：按钮仅展示交互，不实际执行命令。'));
};

// ============ reserved：预留占位面板 ============
renderers.reserved = (body, meta) => {
  const box = el('div', 'reserved-box');
  box.appendChild(el('div', 'reserved-icon', '🕐'));
  box.appendChild(el('div', 'reserved-title', '预留'));
  box.appendChild(el('div', 'reserved-sub', meta.reserveNote || '待规划功能，敬请期待。'));
  body.appendChild(box);
};

// ============ wb-cards：卡片墙（通用 · 2026-10-27）============
// 用法一（默认，工作台定制场景）：不给 groups ⇒ 「模板 / 客户」两段（读 03-客户\ 与 \_模板\）。
// 用法二（通用项目卡）：给 meta.groups = [{ label, root, list?, tone?, icon?, note? }]
//   · list:false（默认）→ root 本身一张卡（快捷打开某个项目目录）
//   · list:true          → 列 root 下的子目录，每个子目录一张卡
// 卡片副标题：优先 root\05-状态.md 的「阶段：」行，其次 root\说明.md 的第一条正文，最后 note。
// 点卡片 = app.app.openPath 打开该文件夹；⛔ 只读，不写不删任何文件。
renderers['wb-cards'] = (body, meta) => {
  const K = window.app || {};
  const OA = K.oa || null, APP = K.app || null, F = K.file || null;
  const BASE = String((meta && meta.root) || '<工作台>');
  const TPL_DIR = BASE + '\\_模板';
  const NOT_SCENE = { '外壳': 1, '引擎': 1 };
  const GROUPS = (meta && Array.isArray(meta.groups) && meta.groups.length) ? meta.groups : null;
  body.classList.add('wbc-body');
  const wrap = el('div', 'wbc');
  const head = el('div', 'wbc-head');
  head.appendChild(el('span', 'wbc-title', (meta && meta.label) || (GROUPS ? '项目' : '模板与客户')));
  const cntEl = el('span', 'wbc-count', '…');
  head.appendChild(cntEl);
  wrap.appendChild(head);
  const list = el('div', 'wbc-list');
  wrap.appendChild(list);
  body.appendChild(wrap);
  let gone = false;

  function ls(p) {
    if (!OA || !OA.filesLocal) return Promise.resolve(null);
    return Promise.resolve(OA.filesLocal(p)).then(function (r) {
      if (!r || r.ok === false) return null;
      return r.rows || [];
    }).catch(function () { return null; });
  }
  function read(p) {
    if (!F || !F.read) return Promise.resolve('');
    return Promise.resolve(F.read(p)).then(function (r) {
      return (typeof r === 'string') ? r : ((r && (r.text || r.content)) || '');
    }).catch(function () { return ''; });
  }
  function dirsOf(rows) {
    return (rows || []).filter(function (it) { return it && it.isDir && String(it.name).charAt(0) !== '_'; });
  }
  function pickStatus(txt) {
    const lines = String(txt || '').split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
    for (let i = 0; i < lines.length; i++) {
      if (/^阶段[:：]/.test(lines[i])) return lines[i].replace(/^阶段[:：]\s*/, '').replace(/\*\*/g, '').slice(0, 90);
    }
    for (let j = 0; j < lines.length; j++) {
      if (!/^#/.test(lines[j]) && !/^```/.test(lines[j])) return lines[j].replace(/\*\*/g, '').slice(0, 90);
    }
    return '';
  }
  function statusOf(dir) {
    return read(dir + '\\05-状态.md').then(function (a) {
      const s = pickStatus(a);
      if (s) return s;
      return read(dir + '\\说明.md').then(function (b) { return pickStatus(b); });
    });
  }
  function openFolder(p) {
    if (APP && APP.openPath) { Promise.resolve(APP.openPath(p)).catch(function () { return null; }); return; }
    if (APP && APP.revealPath) { Promise.resolve(APP.revealPath(p)).catch(function () { return null; }); return; }
    wrap.appendChild(el('div', 'wbc-note', '这个版本没有打开文件夹的能力（app.app.openPath）'));
  }
  function card(tone, title, path, icon) {
    const cls = tone === 'gold' ? 'wbc-tpl' : (tone === 'blue' ? 'wbc-cus' : 'wbc-plain');
    const b = el('button', 'wbc-card ' + cls);
    b.type = 'button';
    b.title = path;
    b.appendChild(el('div', 'wbc-ico', icon || '📁'));
    const mid = el('div', 'wbc-mid');
    mid.appendChild(el('div', 'wbc-nm', title));
    const sub = el('div', 'wbc-sub', '');
    mid.appendChild(sub);
    mid.appendChild(el('div', 'wbc-path', path));
    b.appendChild(mid);
    b.addEventListener('click', function () { openFolder(path); });
    return { node: b, sub: sub };
  }
  function groupTitle(title, tone) {
    const g = el('div', 'wbc-grp ' + (tone === 'gold' ? 'wbc-gold' : (tone === 'blue' ? 'wbc-blue' : 'wbc-plain')));
    g.appendChild(el('div', 'wbc-grp-t', title));
    return g;
  }
  function note(txt) {
    list.innerHTML = '';
    list.appendChild(el('div', 'wbc-note', txt));
    cntEl.textContent = '0';
  }
  function setSub(c, p) {
    statusOf(p).then(function (s) {
      if (gone) return;
      c.sub.textContent = s || '（点一下在资源管理器打开）';
    });
  }

  // ---- 通用：meta.groups ----
  function renderGroups() {
    let total = 0;
    let pending = 0;
    const done = function () { if (!gone) cntEl.textContent = String(total); };
    GROUPS.forEach(function (g) {
      const gTitle = String(g.label || '');
      const gRoot = String(g.root || '');
      const tone = g.tone || 'plain';
      const icon = g.icon || '📁';
      if (!gRoot) return;
      if (g.list) {
        const box = groupTitle(gTitle, tone);
        list.appendChild(box);
        pending++;
        ls(gRoot).then(function (rows) {
          if (gone) return;
          const ds = dirsOf(rows);
          if (!ds.length) { box.appendChild(el('div', 'wbc-note', '（目录读不到 or 里面没有子目录）')); }
          ds.forEach(function (d) {
            const p = gRoot + '\\' + d.name;
            const c = card(tone, d.name, p, icon);
            box.appendChild(c.node);
            total++;
            setSub(c, p);
          });
          cntEl.textContent = String(total);
        });
      } else {
        const c = card(tone, gTitle || gRoot.split('\\').pop(), gRoot, icon);
        list.appendChild(groupTitle('', tone));
        list.appendChild(c.node);
        total++;
        if (g.note) { c.sub.textContent = String(g.note); }
        else setSub(c, gRoot);
        cntEl.textContent = String(total);
      }
    });
    if (!total) note('还没有配置项目（meta.groups 是空的）。');
  }

  // ---- 默认：模板 + 客户 ----
  function renderLegacy() {
    Promise.all([ls(TPL_DIR), ls(BASE)]).then(function (r) {
      if (gone) return;
      const tpls = dirsOf(r[0]), custs = dirsOf(r[1]);
      list.innerHTML = '';
      cntEl.textContent = String(tpls.length + custs.length);
      if (!tpls.length && !custs.length) { note('这里还没有模板或客户目录。'); return; }
      if (tpls.length) {
        list.appendChild(groupTitle('模板', 'gold'));
        tpls.forEach(function (it) {
          const p = TPL_DIR + '\\' + it.name;
          const c = card('gold', it.name, p, '📦');
          list.appendChild(c.node);
          ls(p).then(function (rows) {
            if (gone) return;
            const n = dirsOf(rows).filter(function (d) { return !NOT_SCENE[d.name]; }).length;
            c.sub.textContent = '模板 · ' + n + ' 场景';
          });
        });
      }
      if (custs.length) {
        list.appendChild(groupTitle('客户', 'blue'));
        custs.forEach(function (it) {
          const p = BASE + '\\' + it.name;
          const c = card('blue', it.name, p, '👤');
          list.appendChild(c.node);
          setSub(c, p);
        });
      }
    }).catch(function () { if (!gone) note('读交付目录时出错（已忽略，不影响其它面板）'); });
  }

  if (GROUPS) renderGroups(); else renderLegacy();

  return function () { gone = true; };
};

// ============ app-window：把外部工业软件窗口内置成面板（2026-10-28 · 客户「<客户>」）============
// meta.app = { label, exe, match:{process,titleHas}, launchArgs, mode:'overlay'|'capture', chrome:'strip'|'keep', keepRatio, closeWithPanel }
// 机制：主进程 owner-overlay（scripts\app-embed-agent.ps1）——软件保持一级窗口，GUI 当它的 owner，再按屏幕坐标贴到面板上。
// 失败/未启动时只显示提示与按钮，不报错；切场景/销毁时按 closeWithPanel 释放 owner。
renderers['app-window'] = (body, meta, head) => {
  const A = (window.app && window.app.appwin) || null;
  const CFG = (meta && meta.app) || {};
  const PROC = String((CFG.match && CFG.match.process) || '').trim();
  const EXE = String(CFG.exe || '').trim();
  const ARGS = Array.isArray(CFG.launchArgs) ? CFG.launchArgs : [];
  const CLOSE_WITH_PANEL = !!CFG.closeWithPanel;
  body.classList.add('aw-body');
  const wrap = el('div', 'aw');
  const stage = el('div', 'aw-stage');
  const note = el('div', 'aw-note', '未连接 · 点上面的「启动」或「重连」');
  stage.appendChild(note);
  wrap.appendChild(stage);
  body.appendChild(wrap);
  let gone = false, embedded = false, timer = null, moveT = null, minimized = false;

  if (head) {
    head.classList.add('file-head');
    const acts = el('div', 'file-head-acts');
    const bLaunch = el('button', 'kneu-btn', '▶ 启动');
    const bRe = el('button', 'kneu-btn', '⟲ 重连');
    const bRel = el('button', 'kneu-btn', '⤢ 释放');
    [bLaunch, bRe, bRel].forEach(function (b) { b.type = 'button'; acts.appendChild(b); });
    head.appendChild(acts);
    bLaunch.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (!A) { say('这个外壳版本没有窗口嵌入能力（app.appwin）'); return; }
      if (!EXE) { say('没有配置 exe 路径：请在场景 json 的 app.exe 里填上（客户机上可能不在一处）'); return; }
      say('正在启动 ' + (CFG.label || PROC) + ' …');
      Promise.resolve(A.launch(EXE, ARGS)).then(function (r) {
        if (r && r.ok) { say('已启动，正在找窗口…'); setTimeout(connect, 2500); }
        else say('启动失败：' + ((r && (r.err || r.path)) || '未知'));
      });
    });
    bRe.addEventListener('click', function (ev) { ev.stopPropagation(); connect(); });
    bRel.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (!A) return;
      Promise.resolve(A.release()).then(function () { embedded = false; say('已释放（软件回到普通窗口）'); });
    });
  }

  function say(t) { note.textContent = t; }
  function rect() {
    const r = stage.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
  }
  function connect() {
    if (gone || !A) { if (!A) say('这个外壳版本没有窗口嵌入能力（app.appwin）'); return; }
    if (!PROC) { say('场景 json 没配 app.match.process（进程名）'); return; }
    say('正在找 ' + PROC + ' 的窗口…');
    Promise.resolve(A.status(PROC)).then(function (st) {
      if (gone) return;
      minimized = !!(st && st.minimized);
      if (!st || !st.ok || !st.found) { embedded = false; say('没找到 ' + PROC + ' 的窗口 —— 先「启动」它，或确认进程名对不对'); return; }
      Promise.resolve(A.embed(PROC, rect())).then(function (r) {
        if (gone) return;
        if (r && r.ok) {
          embedded = true;
          say(minimized ? '窗口是**最小化**的：已保留上一帧，点「重连」恢复窗口' : '已内置（拖动分隔条会自动贴合）');
        } else {
          embedded = false;
          say('内置失败：' + ((r && r.err) || '未知') + '（可先用「启动」把软件打开）');
        }
      });
    });
  }
  function follow() {
    if (!embedded || gone || !A) return;
    if (moveT) clearTimeout(moveT);
    moveT = setTimeout(function () { if (!gone) Promise.resolve(A.move(rect())).catch(function () { return null; }); }, 200);
  }
  if (window.ResizeObserver) {
    const ro = new ResizeObserver(follow);
    ro.observe(stage);
    window.addEventListener('resize', follow);
    // 清理
    var cleanup = function () {
      try { ro.disconnect(); } catch (e) { wbWarn(e) }
      window.removeEventListener('resize', follow);
    };
    setTimeout(connect, 400);
    timer = setInterval(function () { if (!gone && !embedded) connect(); }, 6000);
    return function () {
      gone = true;
      cleanup();
      if (timer) clearInterval(timer);
      if (moveT) clearTimeout(moveT);
      if (embedded && CLOSE_WITH_PANEL && A) Promise.resolve(A.release()).catch(function () { return null; });
    };
  }
  // 老壳（没有 ResizeObserver）：只连一次
  setTimeout(connect, 400);
  timer = setInterval(function () { if (!gone && !embedded) connect(); }, 6000);
  return function () {
    gone = true;
    if (timer) clearInterval(timer);
    if (moveT) clearTimeout(moveT);
    if (embedded && CLOSE_WITH_PANEL && A) Promise.resolve(A.release()).catch(function () { return null; });
  };
};
