// 渲染分区 · neuron 异常清单（从 renderers-neuron.js 拆出 · 2026-12-07）
// 悬空边 / 路径失效 / 孤立点三类清单；只做只读修复，重建索引走功能台。
// 顶层只声明 function（⟳ 热重载会重复执行本文件，const/let 会重复声明报错）。
function createNeuronAnomalies(ctx) {
  const anom = ctx.anom
  const stat = ctx.stat
  const nodes = ctx.nodes
  const ROOT = ctx.ROOT
  const EDGE_LABEL = ctx.EDGE_LABEL
  const el = ctx.el
  const wbWarn = ctx.wbWarn
  const load = ctx.load
  const getAnomData = ctx.getAnomData
  const getOpenNode = ctx.getOpenNode

  function anomToast(msg, bad, ms) {
    try {
      if (typeof window.__tbsToast === 'function') window.__tbsToast(msg, !!bad, ms || (bad ? 9000 : 5000));
      else stat.textContent = msg;
    } catch (e) { wbWarn(e, 'neuron.toast') }
  }
  function anomClose() { anom.classList.remove('on'); anom.innerHTML = ''; }
  function nodeById(id) {
    var hit = nodes.filter(function (n) { return n.id === id; })[0];
    return hit || null;
    }
  function openPathOf(p, asDir) {
    if (!p) return;
    var APP = (window.app && window.app.app) || null;
    if (asDir && APP && APP.revealPath) { Promise.resolve(APP.revealPath(p)).catch(function (e) { wbWarn(e, 'neuron.reveal') }); return; }
    ctx.getOpenNode()({ path: p, isDir: !!asDir });
  }
  // 一键修：重跑「场景记忆索引 --all」。_索引.json 是可再生产物，重写它不动任何正文
  function anomRebuild(btn) {
    var api = (window.app && window.app.feature) || null;
    if (!api || typeof api.run !== 'function') { anomToast('这个宿主没有功能台（重启一次工作台）', true, 8000); return; }
    var now = Date.now();
    if (!btn._armed || now - btn._armed > 6000) {
      btn._armed = now;
      btn.textContent = '再点一次：重建索引';
      anomToast('会重跑「场景记忆索引 --all」（重写 _索引.json，不动正文），6 秒内再点一次才执行', false, 8000);
      setTimeout(function () { btn._armed = 0; btn.textContent = '⚙ 一键修：重建索引'; }, 6200);
      return;
    }
    btn._armed = 0; btn.disabled = true; btn.textContent = '重建中…';
    Promise.resolve(api.run('scene-mem-index', 'all', {})).then(function (r) {
      btn.disabled = false;
      if (r && r.ok) {
        btn.textContent = '✓ 已重建';
        anomToast('索引已重建，图上正在重读', false, 5000);
        setTimeout(function () { try { load(); } catch (e) { wbWarn(e, 'neuron.reload') } }, 400);
      } else {
        btn.textContent = '重建失败（看输出）';
        anomToast('重建没成：' + ((r && (r.message || r.reason)) || '去控制台看那张卡的输出'), true, 9000);
      }
    }).catch(function (e) {
      btn.disabled = false; btn.textContent = '重建失败';
      wbWarn(e, 'neuron.fix');
      anomToast('重建没成：' + ((e && e.message) || e), true, 9000);
    });
  }
  // 为什么这条边悬空：把「缺哪个 id / 该是哪个 id」直接说出来，而不是只报数
  function whyDangling(r) {
    var out = '';
    if (String(r.b).indexOf('area-') === 0) {
      var lbl = String(r.b).slice(5);
      var real = ctx.getAnomData().areaIdByLabel[lbl];
      out = real
        ? '这条边把中文区域名当成了节点 id（写成 ' + r.b + '，图上真实 id 是 ' + real + '）'
        : '图里没有「' + lbl + '」这个区域节点（登记表 owner 与目录扫描都没给出这个 id）';
    } else {
      out = (!nodeById(r.a) ? '起点 ' + r.a + ' 不在图上；' : '') + (!nodeById(r.b) ? '终点 ' + r.b + ' 不在图上' : '');
    }
    var k = EDGE_LABEL[r.kind] || r.kind;
    return (k ? '[' + k + '] ' : '') + (out || '两端节点都已不在，或图被过滤');
  }
  function anomOpen(type) {
    anom.innerHTML = '';
    anom.classList.add('on');
    var title = type === 'dangling' ? '悬空边：两端有一端不在图上，所以没画'
      : type === 'missing' ? '路径失效：节点指向的文件/目录已不存在'
        : '孤立：这些点一条连线都没有';
    var top = el('div', 'kneu-anom-h');
    top.appendChild(el('span', 'kneu-anom-t', title));
    var close = el('button', 'kneu-btn', '✕ 关');
    close.type = 'button';
    close.addEventListener('click', function (ev) { ev.stopPropagation(); anomClose(); });
    top.appendChild(close);
    anom.appendChild(top);

    var list = el('div', 'kneu-anom-list');
    var rows = (type === 'dangling') ? ctx.getAnomData().dangling : (type === 'missing' ? ctx.getAnomData().missing : ctx.getAnomData().lone);
    if (!rows.length) list.appendChild(el('div', 'kneu-anom-s', '这一项现在是 0 —— 没有可修的。'));
    if (type === 'dangling') {
      var bar = el('div', 'kneu-anom-bar');
      var fix = el('button', 'kneu-btn', '⚙ 一键修：重建场景索引');
      fix.type = 'button';
      fix.title = '重跑 场景记忆索引 --all：重建各场景 _索引.json 与 场景目录.json（可再生产物，不动正文）';
      fix.addEventListener('click', function (ev) { ev.stopPropagation(); anomRebuild(fix); });
      bar.appendChild(fix);
      var bReg = el('button', 'kneu-btn', '📂 打开区域登记表');
      bReg.type = 'button';
      bReg.title = ROOT + '\\索引.json —— 区域 owner（面板 id）写错了就在这里改';
      bReg.addEventListener('click', function (ev) {
        ev.stopPropagation();
        var APP = (window.app && window.app.app) || null;
        if (APP && APP.revealPath) Promise.resolve(APP.revealPath(ROOT + '\\索引.json')).catch(function (e) { wbWarn(e, 'neuron.reveal') });
        else anomToast('这个宿主没有定位通道（重启一次工作台）', true, 6000);
      });
      bar.appendChild(bReg);
      bar.appendChild(el('span', 'kneu-anom-s', '重建索引管「目录/场景清单过期」；若还报悬空，就是登记表里区域 owner 与场景面板 id 不一致 —— 点「打开区域登记表」按提示改'));
      anom.appendChild(bar);
    }
    rows.slice(0, 60).forEach(function (r) {
      var row = el('div', 'kneu-anom-r');
      if (type === 'dangling') {
        var from = nodeById(r.a);
        row.appendChild(el('span', 'kneu-anom-n', (from ? from.label : r.a) + '  →  ' + r.b));
        row.appendChild(el('div', 'kneu-anom-why', whyDangling(r)));
        var acts = el('div', 'kneu-anom-acts');
        if (from && from.path) {
          var bOpen2 = el('button', 'kneu-btn', from.isDir ? '📂 打开目录' : '📂 打开来源文件');
          bOpen2.type = 'button';
          bOpen2.addEventListener('click', function (ev) { ev.stopPropagation(); openPathOf(from.path, from.isDir); });
          acts.appendChild(bOpen2);
        }
        var bCopyId = el('button', 'kneu-btn', '⧉ 复制缺的 id');
        bCopyId.type = 'button';
        bCopyId.addEventListener('click', function (ev) {
          ev.stopPropagation();
          try { navigator.clipboard.writeText(String(r.b)); bCopyId.textContent = '✓ 已复制'; } catch (e) { wbWarn(e, 'neuron.copy') }
        });
        acts.appendChild(bCopyId);
        row.appendChild(acts);
      } else {
        row.appendChild(el('span', 'kneu-anom-n', r.label + '（' + (r.kindName || r.kind) + '）'));
        row.appendChild(el('div', 'kneu-anom-why', r.path || '（运行时派生节点，没有文件）'));
        var acts2 = el('div', 'kneu-anom-acts');
        if (r.path) {
          var bOpen3 = el('button', 'kneu-btn', '📂 打开');
          bOpen3.type = 'button';
          bOpen3.addEventListener('click', function (ev) { ev.stopPropagation(); openPathOf(r.path, type === 'missing' ? false : false); });
          acts2.appendChild(bOpen3);
          var bDir = el('button', 'kneu-btn', '🗂 定位');
          bDir.type = 'button';
          bDir.addEventListener('click', function (ev) { ev.stopPropagation(); openPathOf(r.path, true); });
          acts2.appendChild(bDir);
          var bCp = el('button', 'kneu-btn', '⧉ 复制路径');
          bCp.type = 'button';
          bCp.addEventListener('click', function (ev) {
            ev.stopPropagation();
            try { navigator.clipboard.writeText(String(r.path)); bCp.textContent = '✓ 已复制'; } catch (e) { wbWarn(e, 'neuron.copy') }
          });
          acts2.appendChild(bCp);
        }
        row.appendChild(acts2);
      }
      list.appendChild(row);
    });
    if (rows.length > 60) list.appendChild(el('div', 'kneu-anom-s', '还有 ' + (rows.length - 60) + ' 条没列（同样的两条一行，先处理上面这些）'));
    if (type === 'dangling' && ctx.getAnomData().depSkip && ctx.getAnomData().depSkip.length) {
      list.appendChild(el('div', 'kneu-anom-h2', '另外 ' + ctx.getAnomData().depSkip.length + ' 处：区域正文提到了别的区域名，但图上没有那个区域 —— 按设计不连线'));
      ctx.getAnomData().depSkip.slice(0, 20).forEach(function (d) {
        list.appendChild(el('div', 'kneu-anom-s', '「' + d.fromLabel + '」提到了「' + d.toLabel + '」'));
      });
    }
    anom.appendChild(list);
  }

  return {
    anomToast: anomToast,
    anomClose: anomClose,
    nodeById: nodeById,
    openPathOf: openPathOf,
    anomRebuild: anomRebuild,
    whyDangling: whyDangling,
    anomOpen: anomOpen
  }
}
