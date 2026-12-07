// 渲染分区 · neuron 数据层（从 renderers-neuron.js 拆出 · 2026-12-07）
// 放索引读取 / 体量探测 / 联想聚类 / 项目记忆卫星 / 下钻条目分页；节点与边仍由主文件持有。
// 顶层只声明 function（⟳ 热重载会重复执行本文件，const/let 会重复声明报错）。
function createNeuronData(ctx) {
  const F = ctx.F
  const P = ctx.P
  const nodes = ctx.nodes
  const edges = ctx.edges
  const wbWarn = ctx.wbWarn
  const setNAssoc = ctx.setNAssoc
  const setNTopics = ctx.setNTopics

  function readText(p) {
    if (!F || !F.read) return Promise.resolve('');
    return Promise.resolve(F.read(p)).then(function (r) {
      return (typeof r === 'string') ? r : ((r && (r.text || r.content)) || '');
    }).catch(function () { return ''; });
  }
  // 自动记忆健康：2026-12-02（用户）标题行不再放副标题 ⇒ 失败改用顶栏通知，同一条错误只提示一次；
  //   不新增按钮、不弹窗，用户不打开命令行也能看到「上次采集挂了」。
  var lastAutoErr = '';
  function paintAutoHealth() {
    if (!P.dataDir) return;
    readText(P.dataDir + '\\pet\\自主记忆.json').then(function (txt) {
      if (!txt) return;
      var st = null;
      try { st = JSON.parse(txt); } catch (e) { return; }
      var err = st && st.error ? String(st.error) : '';
      if (!err) { lastAutoErr = ''; return; }
      if (err === lastAutoErr) return;
      lastAutoErr = err;
      try {
        if (typeof window.__tbsToast === 'function') window.__tbsToast('自动记忆失败：' + err.slice(0, 60), true, 8000);
      } catch (e) { wbWarn(e) }
    }).catch(function (e) { wbWarn(e); });
  }
  function statSize(p) {
    if (!F || !F.stat) return Promise.resolve(0);
    return Promise.resolve(F.stat(p)).then(function (r) {
      return (r && (r.size || (r.stat && r.stat.size))) || 0;
    }).catch(function () { return 0; });
  }
  // 2026-10-27 审计⑤：路径存在校验（kun:file:stat 缺失时返回 {ok:true, exists:false}，不抛错）
  function statOk(p) {
    if (!F || !F.stat || !p) return Promise.resolve(false);
    return Promise.resolve(F.stat(p)).then(function (r) {
      if (!r || r.ok === false) return false;
      if (r.exists === false) return false;
      return !!(r.isDir || r.size != null || r.stat);
    }).catch(function () { return false; });
  }

  // ---------- 联想层（2026-11-13 B 层） ----------
  //   数据面：每个场景的 `_索引.json`（工具\scene-memory.mjs 索引 产出，含 title/date/tags/evidence）。
  //   连线规则：标题 + 标签切中文二元词（bigram）与英文词，按 IDF 加权；同一对条目重合越多分越高。
  //   汇总到场景对 → 取最强 3 条 → 够阈值才连，每个场景最多 3 条联想边。
  //   宁可少连也不糊成一团：标签里大量「决策」「坑」这类通用词，靠 IDF 自动压掉。
  var ASSOC_STOP = {
    '决策': 1, '坑': 1, '通知': 1, '记忆': 1, '场景': 1, '项目': 1, '会话': 1, '问题': 1, '不能': 1,
    '不要': 1, '必须': 1, '工作台': 1, '目录': 1, '文件': 1, '一个': 1, '没有': 1, '时候': 1,
    '还是': 1, '不是': 1, '就是': 1, '这个': 1, '那个': 1, '可以': 1, '需要': 1, '已经': 1,
    '工具': 1, '面板': 1, '代码': 1, '规则': 1, '文档': 1
  };
  function gramsOf(s) {
    var out = {};
    var run = String(s || '').toLowerCase().match(/[\u4e00-\u9fff]+/g) || [];
    run.forEach(function (r) {
      for (var i = 0; i < r.length - 1; i++) {
        var g = r.slice(i, i + 2);
        if (!ASSOC_STOP[g]) out[g] = 1;
      }
    });
    (String(s || '').toLowerCase().match(/[a-z0-9][a-z0-9_.\-]{2,}/g) || []).forEach(function (w) {
      if (!ASSOC_STOP[w]) out[w] = 1;
    });
    return out;
  }
  // 新鲜度：45 天线性衰减到 0 —— 新写的记忆亮，旧的自然暗下去
  function heatOf(dateStr) {
    var d = String(dateStr || '').slice(0, 10);
    if (!d) return 0.45;
    var t = Date.parse(d + 'T00:00:00');
    if (!isFinite(t)) return 0.45;
    var days = (Date.now() - t) / 86400000;
    return Math.max(0, Math.min(1, 1 - days / 45));
  }

  // 主题标签：标题里最长公共子串（「改混合行尾」「工作区」这种），比二元词拼接可读
  function cleanText(s) {
    return String(s || '').replace(/[`~"'“”‘’（）()【】\[\]{}<>:：,，。.!！?？/\\|]+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function lcsOf(a, b) {
    a = String(a || ''); b = String(b || '');
    if (!a || !b) return '';
    var best = '', dp = new Array(b.length + 1);
    for (var z = 0; z < dp.length; z++) dp[z] = 0;
    for (var i = 1; i <= a.length; i++) {
      var prev = 0;
      for (var j = 1; j <= b.length; j++) {
        var tmp = dp[j];
        if (a.charAt(i - 1) === b.charAt(j - 1)) {
          dp[j] = prev + 1;
          if (dp[j] > best.length) best = a.slice(i - dp[j], i);
        } else dp[j] = 0;
        prev = tmp;
      }
    }
    return best.trim();
  }

  function buildAssociations() {
    var nAssoc = 0;                              // 每次重读重算，别留上一轮的数
    var areaNodes = nodes.filter(function (n) { return n.kind === 'area'; });
    var projNodes = nodes.filter(function (n) { return n.kind === 'project'; });
    var loads = areaNodes.map(function (n) {
      if (!n.sceneIndex) return Promise.resolve();
      return readText(n.sceneIndex).then(function (txt) {
        var d = null;
        try { d = txt ? JSON.parse(txt) : null; } catch (e) { d = null; }
        var es = [];
        if (d && Array.isArray(d.entries)) {
          d.entries.forEach(function (e) {
            var g = gramsOf(String(e.title || '') + ' ' + (Array.isArray(e.tags) ? e.tags.join(' ') : ''));
            var ds = Array.isArray(e.distinct) ? e.distinct.map(String) : [];
            // distinct：作者标了「这词跟别处不是一回事」⇒ 联想层不再拿它连边（词像义不同的硬保护）
            if (ds.length) {
              Object.keys(g).forEach(function (k) {
                if (ds.some(function (w) { return w && k.indexOf(w) >= 0; })) delete g[k];
              });
            }
            es.push({
              title: String(e.title || ''),
              ct: cleanText(e.title),
              date: String(e.date || '').slice(0, 10),
              g: g,
              distinct: ds,
              // 条目的相对路径（`决策\xxx.md`）：主题节点要能打开"来源"的真实文件
              rawPath: String(e.path || ''),
              // 下钻卡片要的展示字段（2026-11-25）：标题不再硬截断、摘要与人物/通道进详情
              kind: String(e.kind || ''),
              displayTitle: String(e.displayTitle || e.title || ''),
              summary: String(e.summary || ''),
              channel: String(e.channel || e.source || ''),
              person: String(e.person || ''),
              status: String(e.status || ''),
              archived: !!e.archived
            });
          });
        }
        n.entries = es;
        n.entryRows = es;
        n.hasIndex = !!(d && Array.isArray(d.entries));
        n.profile = String((d && d.profile) || n.profile || '');
        n.entryCount = es.length;
        n.empty = !!(d && Array.isArray(d.entries)) && !es.length;   // 索引就绪但 0 条：画空核，不画实心点
        n.freshAt = es.reduce(function (m, e) { return e.date > m ? e.date : m; }, '');
      });
    });
    var projLoads = projNodes.map(function (n) {
      if (!n.memoryIndex) return Promise.resolve();
      return readText(n.memoryIndex).then(function (txt) {
        var d = null;
        try { d = txt ? JSON.parse(txt) : null; } catch (e) { d = null; }
        if (!d || !Array.isArray(d.docs)) return;
        n.docCount = d.docs.length;
        var catSet = {};
        d.docs.forEach(function (x) { catSet[String(x.category || '')] = 1; });
        n.docCatN = Object.keys(catSet).length;
        n.freshAt = d.docs.reduce(function (m, x) { return String(x.date || '') > m ? String(x.date || '') : m; }, '');
      });
    });
    return Promise.all(loads.concat(projLoads)).then(function () {
      // 1. 全体条目 DF → IDF（通用词自动降权）
      var all = [];
      areaNodes.forEach(function (n) { (n.entries || []).forEach(function (e) { all.push(e); }); });
      var df = {};
      all.forEach(function (e) { for (var g in e.g) df[g] = (df[g] || 0) + 1; });
      var N = Math.max(1, all.length);
      function idf(g) { return Math.log(N / (df[g] || 1)); }
      // 2. 跨场景强命中：条目两两算重合分（sc ≥ 4 才留），并取最长公共子串当主题候选
      var hits = [];
      for (var i = 0; i < areaNodes.length; i++) {
        for (var j = i + 1; j < areaNodes.length; j++) {
          var A = areaNodes[i], B = areaNodes[j];
          if (!(A.entries && A.entries.length && B.entries && B.entries.length)) continue;
          A.entries.forEach(function (ea) {
            B.entries.forEach(function (eb) {
              var sc = 0, sh = [];
              for (var g in ea.g) if (eb.g[g]) { sc += idf(g); sh.push(g); }
              if (sc < 4) return;
              hits.push({
                a: A.id, b: B.id, sa: ea.title, sb: eb.title, sc: sc, sh: sh, label: lcsOf(ea.ct, eb.ct),
                // 来源条目的绝对路径（主题不是文件，但它的两端是）
                pa: (A.memDir && ea.rawPath) ? memFullPath(A.memDir, ea.rawPath) : '',
                pb: (B.memDir && eb.rawPath) ? memFullPath(B.memDir, eb.rawPath) : ''
              });
            });
          });
        }
      }
      // 3. 按共享词聚类：一个主题 = 一组互相咬合的命中
      //   这样「主题」才是枢纽节点：一个主题连到它出现的所有场景（1→N），一个场景连到多个主题（N→1）。
      var parent = [];
      for (var hi = 0; hi < hits.length; hi++) parent[hi] = hi;
      function findRoot(x) { return parent[x] === x ? x : (parent[x] = findRoot(parent[x])); }
      var gramOwner = {};
      hits.forEach(function (h, k) {
        h.sh.forEach(function (g) {
          if (gramOwner[g] == null) { gramOwner[g] = k; return; }
          var r1 = findRoot(k), r2 = findRoot(gramOwner[g]);
          if (r1 !== r2) parent[r1] = r2;
        });
      });
      var clusters = {};
      hits.forEach(function (h, k) {
        var r = findRoot(k);
        (clusters[r] = clusters[r] || []).push(h);
      });
      var BADLABEL = { '写的是': 1, '用户当': 1, '第一': 1, '目记': 1, '共享记': 1, '场景记': 1 };
      var topics = [];
      Object.keys(clusters).forEach(function (r) {
        var hs = clusters[r], sceneIds = [], score = 0, best = null;
        hs.forEach(function (h) {
          if (sceneIds.indexOf(h.a) < 0) sceneIds.push(h.a);
          if (sceneIds.indexOf(h.b) < 0) sceneIds.push(h.b);
          score += h.sc;
          // 标签取簇里分最高、长度合适、不是碎词的那条
          if (h.label && h.label.length >= 3 && h.label.length <= 14 && !BADLABEL[h.label] && (!best || h.sc > best.sc)) best = h;
        });
        if (sceneIds.length < 2 || score < 8 || !best) return;
        topics.push({ label: best.label, scenes: sceneIds, score: score, sa: best.sa, sb: best.sb, pa: best.pa, pb: best.pb });
      });
      topics.sort(function (x, y) { return y.score - x.score; });
      // 4. 主题节点 + 主题→场景边（度=场景数；场景侧的度=参与的主题数）
      var added = 0;
      topics.slice(0, 10).forEach(function (t, ti) {
        var tid = 'topic-' + ti;
        nodes.push({
          id: tid, label: t.label, kind: 'topic', group: 'project', r: 7, path: '', size: 0,
          text: '', topicScenes: t.scenes.length, score: t.score, sampleA: t.sa, sampleB: t.sb,
          samplePathA: t.pa || '', samplePathB: t.pb || ''
        });
        var w = Math.min(3, 1 + t.score / 20);
        t.scenes.forEach(function (sid) {
          edges.push({ a: tid, b: sid, kind: 'assoc', score: t.score, w: w });
          added++;
        });
      });
      nAssoc = added;
      var nTopics = topics.slice(0, 10).length; ctx.setNTopics(nTopics);
      ctx.setNAssoc(nAssoc);
      console.log('[neuron] 联想：主题 ' + nTopics + ' · 主题→场景边 ' + added + ' · 场景 ' + areaNodes.length + ' · 分条条目 ' + N);
      // 4. 新鲜度：场景看最新一条记忆，项目看索引里最新一篇
      nodes.forEach(function (n) {
        if (n.kind === 'area' || n.kind === 'project') n.heat = n.freshAt ? heatOf(n.freshAt) : 0.45;
        else if (n.kind === 'memory' || n.kind === 'skill' || n.kind === 'chain') n.heat = 0.5;
        else n.heat = 0.55;
      });
    });
  }

  // 项目记忆入口（2026-11-30）：全局图原来只有「项目」点，`<项目>\memory\` 里有几篇记忆全靠双击撞。
  //   现在有索引、有篇数的项目挂一枚卫星（像私有记忆挂场景），双击 = 进「项目 → 分类 → 文档」；
  //   文档本身仍不铺全局（一个项目几十篇，铺上去就糊），下钻再看。
  //   数据来自 buildAssociations 刚读到的 docCount / docCatN / freshAt，不额外读盘。
  function attachProjectMemory() {
    nodes.filter(function (n) { return n.kind === 'project' && n.memoryIndex && n.docCount > 0; })
      .forEach(function (p) {
        var id = 'promem-' + p.id;
        nodes.push({
          id: id, label: '项目记忆 ' + p.docCount, kind: 'promem', group: 'memory',
          path: p.memoryIndex, size: 0, projId: p.id,
          docCount: p.docCount, catCount: p.docCatN || 0, freshAt: p.freshAt || '',
          heat: p.freshAt ? heatOf(p.freshAt) : 0.5
        });
        edges.push({ a: p.id, b: id, kind: 'promem' });
      });
  }
  function memFullPath(base, rel) {
    var r = String(rel || '');
    if (/^[A-Za-z]:[\\/]/.test(r) || r.charAt(0) === '\\') return r;
    return base ? (base + '\\' + r.replace(/\//g, '\\')) : r;
  }

  // ---------- 场景记忆下钻（2026-11-25 重做） ----------
  //   原来是三层「场景 → 分类 → 条目」，所有场景按 kind 字母序排（决策/坑/记忆/归档）。
  //   现在按档型给「页签」：人格先看聊过什么 / 答应没办，复盘先看定论；一页只画当前类的条目，
  //   条目卡片是「日期 + 关键词」，全文标题与摘要进详情卡。
  function shortLabelOf(e) {
    var t = cleanText(e.displayTitle || e.title || e.path || '');
    // 通道自动落的对话，标题是「通道对话 · QQ · 日期 · 时间」——不如摘要好认
    if (e.kind === '对话' && t.indexOf('通道对话') >= 0 && e.summary) t = cleanText(e.summary);
    var kw = t.length > 10 ? (t.slice(0, 10) + '…') : t;
    var d = String(e.date || '').slice(5, 10);
    if (e.kind === '待办') return '待办 · ' + kw;
    if (e.kind === '人物') return '人物 · ' + kw;
    return (d ? d + ' · ' : '') + kw;
  }

  function pagesOfScene(profile, rows) {
    function byKind(k) { return rows.filter(function (e) { return e.kind === k; }); }
    var list = [];
    function add(key, label, items) {
      if (items && items.length) list.push({ key: key, label: label + ' ' + items.length, items: items });
    }
    if (profile === 'persona') {
      add('talk', '聊过什么', byKind('对话'));
      add('todo', '答应没办', byKind('待办'));
      add('diary', '这一周', byKind('日记'));
      add('long', '记得的事', byKind('记忆'));
      add('decision', '决策', byKind('决策'));
      add('pit', '坑', byKind('坑'));
      add('archive', '留档', byKind('归档'));
    } else if (profile === 'life') {
      add('content', '看什么', byKind('内容'));
      add('diary', '这一周', byKind('日记'));
      add('todo', '答应没办', byKind('待办'));
      add('decision', '决策', byKind('决策'));
      add('pit', '坑', byKind('坑'));
    } else if (profile === 'review') {
      add('verdict', '定论', byKind('定论'));
      add('lesson', '教训', byKind('决策'));
      add('pit', '坑', byKind('坑'));
      add('archive', '留档', byKind('归档'));
    } else if (profile === 'channel') {
      add('people', '人物', byKind('人物'));
      add('decision', '决策', byKind('决策'));
      add('pit', '坑', byKind('坑'));
      add('archive', '留档', byKind('归档'));
    } else if (profile === 'ops') {
      add('record', '记录', byKind('记录'));
      add('decision', '决策', byKind('决策'));
      add('pit', '坑', byKind('坑'));
      add('archive', '留档', byKind('归档'));
    } else {
      [['decision', '决策', '决策'], ['pit', '坑', '坑'], ['verdict', '定论', '定论'],
      ['long', '记忆', '记忆'], ['archive', '留档', '归档']].forEach(function (x) { add(x[0], x[1], byKind(x[2])); });
    }
    return list;
  }

  return {
    readText: readText,
    paintAutoHealth: paintAutoHealth,
    statSize: statSize,
    statOk: statOk,
    gramsOf: gramsOf,
    heatOf: heatOf,
    cleanText: cleanText,
    lcsOf: lcsOf,
    buildAssociations: buildAssociations,
    attachProjectMemory: attachProjectMemory,
    memFullPath: memFullPath,
    shortLabelOf: shortLabelOf,
    pagesOfScene: pagesOfScene
  }
}
