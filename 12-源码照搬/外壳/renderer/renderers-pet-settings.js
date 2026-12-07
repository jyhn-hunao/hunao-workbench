// 渲染分区 · 桌宠设置 / 形象设置（2026-12-07 从 renderers-git.js 拆出）
//
// 两个独立弹窗入口：window.openPetSettings / window.openPetAppearance。
// 不依赖 git 面板闭包，只用到全局 wbWarn 与 window.app.pet。
/* global wbWarn */
// ============ 桌宠设置弹窗（2026-11-13）============
// 2026-11-25：设置按钮已从标题栏撤掉，统一从场景「设置」卡进（openPetSettings 仍由设置卡调用）；
//   里面一律「能选就选、能填就填」，不让人去改 JSON。
// 数据面：window.app.pet.settingsGet/Set/logTail（主进程 pet:*）；配置仍落 外壳\data\pet\设置.json（本机，不入库）。
// 人格正文（我是谁/语气）与通道凭据不在这里，弹窗只管「参数」。
var PET_TOOLS = [
  ['scene_memory_read', '读各场景记忆（只读）'],
  ['memory_recall', '翻项目记忆'],
  ['memory_write', '记下该记的事'],
  ['dispatch', '派活给别的项目'],
  ['receipt', '回收执'],
  ['file_read', '读本地文件'],
  ['shell', '跑命令行'],
  ['git_push', '推送代码'],
  ['http_post', '对外发请求']
];
var PET_LEVELS = [['read', '只读，不打扰'], ['confirm', '先问我'], ['never', '禁止']];

window.openPetSettings = function (secKey) {
  var api = window.app && window.app.pet;
  if (!api || typeof api.settingsGet !== 'function') {
    try { if (typeof window.__tbsToast === 'function') window.__tbsToast('设置弹窗没接上：主进程/preload 还是旧的，重启一次工作台就能用。', true, 8000); } catch (e) { wbWarn(e) }
    return Promise.resolve(null);
  }
  function mk(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function toast(msg, bad) { try { if (typeof window.__tbsToast === 'function') window.__tbsToast(msg, !!bad, bad ? 8000 : 3000); } catch (e) { wbWarn(e) } }

  return Promise.all([Promise.resolve(api.settingsGet()), Promise.resolve(api.logTail(8)).catch(function () { return { rows: [] }; }), Promise.resolve(api.voiceGet ? api.voiceGet() : null).catch(function () { return null; })]).then(function (a) {
    var r = a[0] || {};
    var s = r.settings || {};
    var v0 = a[2] || {};
    var voice0 = v0.voice || {};
    var scenes = Array.isArray(r.scenes) ? r.scenes : [];
    var persona = s.persona || {};
    var selfName = String(persona.selfName || '饭团');
    var tools = s.tools || {};
    var approval = s.approval || {};
    var quiet = s.quiet || {};
    var speak = s.speak || {};
    var memory = s.memory || {};
    var sess = r.session || {};
    var stats = r.stats || {};
    var files = r.files || {};
    var rows = (Array.isArray(s.routes) ? s.routes : []).map(function (x) {
      return { keywords: (x.keywords || []).slice(), to: String(x.to || ''), level: String(x.level || 'confirm') };
    });
    var logs = (a[1] && a[1].rows) || [];

    // 1. 外壳：遮罩 + 对话框 + 标题栏（点遮罩 / X / Esc 关闭）
    var mask = mk('div', 'psed-mask');
    var dlg = mk('div', 'psed-dlg');
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-label', '桌宠设置');
    var headRow = mk('div', 'psed-head');
    var hWrap = mk('div', 'psed-hw');
    var hT = mk('div', 'psed-title', '桌宠设置');
    var hS = mk('div', 'psed-sub', selfName + '（定位：' + (persona.name || '胡闹的大肥鱼') + '） · 改完点保存即生效，不用碰任何 JSON');
    hWrap.appendChild(hT); hWrap.appendChild(hS);
    var closeBtn = mk('button', 'psed-x', '✕');
    closeBtn.title = '关闭';
    headRow.appendChild(hWrap); headRow.appendChild(closeBtn);
    dlg.appendChild(headRow);

    var body = mk('div', 'psed-body');

    // 2. 顶部分区块导航：点哪个跳哪段
    var navBar = mk('div', 'psed-nav');
    var secsWrap = mk('div', 'psed-secs');
    var jumpMap = {};
    body.appendChild(navBar);
    body.appendChild(secsWrap);
    dlg.appendChild(body);

    function section(key, num, title, hint) {
      var sec = mk('div', 'psed-sec');
      sec.id = 'psed-sec-' + key;
      var h = mk('div', 'psed-hdr');
      var n = mk('span', 'psed-num', String(num));
      var tw = mk('div', 'psed-hdrtx');
      tw.appendChild(mk('div', 'psed-hdr-t', title));
      if (hint) tw.appendChild(mk('div', 'psed-hdr-h', hint));
      h.appendChild(n); h.appendChild(tw);
      var b = mk('div', 'psed-sec-b');
      sec.appendChild(h); sec.appendChild(b);
      secsWrap.appendChild(sec);
      jumpMap[key] = sec;
      return b;
    }
    function navBtn(key, label) {
      var b = mk('button', 'psed-navbtn', label);
      b.addEventListener('click', function () {
        var t = jumpMap[key];
        if (t && t.scrollIntoView) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      navBar.appendChild(b);
    }
    function kv(parent, k, v) {
      var row = mk('div', 'psed-kvrow');
      row.appendChild(mk('div', 'psed-kvk', k));
      row.appendChild(mk('div', 'psed-kvv', v == null || v === '' ? '—' : String(v)));
      parent.appendChild(row);
    }

    // 3. ① 人格卡：定位 / 名字分开 + 固定维度（身份 / 性格 / 说话 / 接法 / 反例 / 在意 / 底线）
    var cardC = section('ov', 1, '人格卡：她是谁', '「胡闹的大肥鱼」是场景定位，「饭团」是她的名字；名字只影响她怎么自称，不改变记忆目录与会话归属');
    navBtn('ov', '人格卡');
    var nameWrap = mk('div', 'psed-field');
    nameWrap.appendChild(mk('div', 'psed-fl', '场景定位'));
    var pName = document.createElement('input');
    pName.className = 'psed-input'; pName.value = String(persona.name || '胡闹的大肥鱼'); pName.maxLength = 30;
    pName.readOnly = true;
    pName.title = '场景定位名：改它要同步记忆目录、会话标题和索引，不在这里改';
    nameWrap.appendChild(pName);
    cardC.appendChild(nameWrap);

    var selfWrap = mk('div', 'psed-field');
    selfWrap.appendChild(mk('div', 'psed-fl', '名字　· 她怎么自称'));
    var sName = document.createElement('input');
    sName.className = 'psed-input'; sName.value = selfName; sName.maxLength = 20;
    sName.placeholder = '例：饭团';
    selfWrap.appendChild(sName);
    cardC.appendChild(selfWrap);

    // 固定维度：填得越具体，她越像一个人，越不像客服
    var PC_FIELDS = [
      ['identity', '我是谁', '身份、来历、外形、一句话的自我认知', '我是谁 · 例：一条住在工作台里的胖鱼，是他的桌宠，也是各处场景背后同一个人'],
      ['personality', '性格', '脾气、情绪怎么表达、喜恶、遇事的第一反应', '性格 · 例：慢热，熟了才贫 / 被夸就嘴硬 / 没把握不硬撑，宁可说「我查下」/ 办不成就直说'],
      ['speech', '说话', '句子长短、标点习惯、口头禅、哪些词不用、自称与称呼的腔调', '句子长短 / 标点 / 口头禅 / 不用哪些词 / 怎么自称、怎么叫他'],
      ['reactions', '遇到消息先怎么接', '六类判断顺序：日常应答 / 情绪承接 / 被夸被试探 / 正事求助 / 边界拒绝 / 不想接', '例：先判断是哪一类，再回；拿不准就自然接话，别只应一声就停'],
      ['counterExamples', '不要这样回', '反例库：哪些腔调、句式、称呼绝对不要出现', '例：不列点、不总结、不演委屈、不连发感叹号'],
      ['care', '我在意什么', '判断标准、偏好、怕什么', '办事优先于好听 / 记住他没明说的 / 怕记错、怕答太满'],
      ['never', '我绝不会', '明确不要的行为（底线）', '不替他对外说话 / 不编没查过的事 / 不动他的账号与密钥']
    ];
    var pcBox = {};
    PC_FIELDS.forEach(function (f) {
      var wrap = mk('div', 'psed-field');
      wrap.appendChild(mk('div', 'psed-fl', f[1] + '　· ' + f[2]));
      var ta = document.createElement('textarea');
      ta.className = 'psed-input psed-area';
      ta.rows = 3; ta.maxLength = 1200;
      ta.value = String(persona[f[0]] || '');
      ta.placeholder = f[3];
      pcBox[f[0]] = ta;
      wrap.appendChild(ta);
      cardC.appendChild(wrap);
    });

    // 3.2 说话硬上限（styleGuard）：以前只藏在 设置.json 里，改一个字都得手改文件。
    //     0 = 不限；这几项由 社交回复 / 自动开口 共用，改完下一轮生效。
    var sg0 = persona.styleGuard || {};
    var SG_DEF = { maxChars: 60, maxSentences: 2, maxQuestions: 1, maxExclamations: 1, maxSegments: 2 };
    var sgWrap = mk('div', 'psed-field');
    sgWrap.appendChild(mk('div', 'psed-fl', '说话硬上限　· 0 = 不额外限制（各通道按自己的默认）'));
    var sgGrid = mk('div', 'psed-grid2');
    var sgBox = {};
    [
      ['maxChars', '单条最多几个字', 0, 500, 10],
      ['maxSentences', '最多几句', 1, 10, 1],
      ['maxQuestions', '最多几个问号', 0, 5, 1],
      ['maxExclamations', '最多几个感叹号', 0, 5, 1],
      ['maxSegments', '最多分几条发', 1, 6, 1]
    ].forEach(function (o) {
      var cell = mk('div', 'psed-field');
      cell.appendChild(mk('div', 'psed-fl', o[1]));
      var inp = document.createElement('input');
      inp.className = 'psed-input';
      inp.type = 'number';
      inp.min = String(o[2]); inp.max = String(o[3]); inp.step = String(o[4]);
      var sv = (sg0[o[0]] === undefined || sg0[o[0]] === null || sg0[o[0]] === '') ? SG_DEF[o[0]] : Number(sg0[o[0]]);
      inp.value = String(isFinite(sv) ? sv : SG_DEF[o[0]]);
      sgBox[o[0]] = inp;
      cell.appendChild(inp);
      sgGrid.appendChild(cell);
    });
    sgWrap.appendChild(sgGrid);
    cardC.appendChild(sgWrap);

    var statLine = mk('div', 'psed-note',
      '记忆 ' + (stats.记忆 == null ? 0 : stats.记忆) + ' 条 · 对话 ' + (stats.对话 == null ? 0 : stats.对话) +
      ' 条 · 决策 ' + (stats.决策 == null ? 0 : stats.决策) + ' 条 · 待办 ' + (stats.待办 == null ? 0 : stats.待办) + ' 件' +
      ' · 开场注入约 ' + Math.round(((Number(stats.私忆字节) || 0) + (Number(stats.近期字节) || 0)) / 1024 * 10) / 10 + ' KB');
    cardC.appendChild(statLine);
    kv(cardC, '绑定会话', (sess.sessionTitle || '（未绑定）') + (sess.sessionId ? ' · ' + String(sess.sessionId).slice(0, 12) + '…' : ''));
    var dataFile = String(files['运行值'] || files.data || '');
    kv(cardC, '参数文件', dataFile ? dataFile.replace(/^.*[\\/]/, '…\\') + '（本机，不进仓库）' : '外壳\\data\\pet\\设置.json（本机，不进仓库）');
    kv(cardC, '记忆目录', String(stats.dir || '引擎数据\\.dsh\\场景记忆\\' + (persona.name || '胡闹的大肥鱼')).replace(/^.*[\\/](场景记忆[\\/][^\\/]+)$/, '…\\$1'));
    kv(cardC, '通道', 'QQ / 飞书等平台卡片在「社交」场景；这里只管她的名字、脾气与权限');

    // 4. ② 主动性：三选一，按钮组比下拉直观
    var actC = section('act', 2, '她主动吗', '「少吭声」= 只答不说；「有事才说」起才会主动开口，仍受下一段免打扰约束');
    navBtn('act', '主动性');
    var actCur = String(persona.proactive || 'low');
    var actBtns = [];
    var actWrap = mk('div', 'psed-segbar');
    [['low', '少吭声'], ['normal', '有事才说'], ['high', '会主动找我']].forEach(function (o) {
      var b = mk('button', 'psed-seg', o[1]);
      b.dataset.v = o[0];
      if (o[0] === actCur) b.classList.add('is-on');
      b.addEventListener('click', function () {
        actCur = o[0];
        actBtns.forEach(function (x) { x.classList.toggle('is-on', x.dataset.v === actCur); });
      });
      actBtns.push(b); actWrap.appendChild(b);
    });
    actC.appendChild(actWrap);

    // 4.1 开口去哪（2026-11-25）：默认发社交通道 —— 生成放不绑面板的独白会话，工作台不再被系统开口任务刷屏
    var spkWrap = mk('div', 'psed-inline');
    spkWrap.appendChild(mk('span', 'psed-vs', '开口去哪'));
    var spkCur = String(speak.delivery || 'channel') === 'panel' ? 'panel' : 'channel';
    var spkBtns = [];
    var spkBar = mk('div', 'psed-segbar');
    [['channel', '发社交通道'], ['panel', '只留工作台']].forEach(function (o) {
      var b = mk('button', 'psed-seg', o[1]);
      b.dataset.v = o[0];
      if (o[0] === spkCur) b.classList.add('is-on');
      b.addEventListener('click', function () {
        spkCur = o[0];
        spkBtns.forEach(function (x) { x.classList.toggle('is-on', x.dataset.v === spkCur); });
      });
      spkBtns.push(b); spkBar.appendChild(b);
    });
    spkWrap.appendChild(spkBar);
    actC.appendChild(spkWrap);
    actC.appendChild(mk('div', 'psed-note', '发社交通道：微信先，不通转 QQ → 飞书 → 其它（顺序在 社交 → 设置 → 出站）。她生成的那一轮在「'
      + String(speak.sessionTitle || '胡闹的大肥鱼 · 开口') + '」这个不绑面板的会话里，所以工作台对话框不会再出现系统开口任务；全通道不通就记进 data\\pet\\开口-未送出.jsonl。只留工作台＝旧行为。'));

    // 5. ③ 节奏：免打扰 + 每小时上限
    var qC = section('quiet', 3, '什么时候别烦你', '这段时间不主动开口（跨零点也算）；「每小时最多几次」防她一小时刷好几遍');
    navBtn('quiet', '节奏');
    var qRow = mk('div', 'psed-inline');
    var qFrom = document.createElement('input'); qFrom.type = 'time'; qFrom.className = 'psed-input'; qFrom.value = String(quiet.from || '23:30');
    var qTo = document.createElement('input'); qTo.type = 'time'; qTo.className = 'psed-input'; qTo.value = String(quiet.to || '08:00');
    var qMax = document.createElement('input'); qMax.type = 'number'; qMax.min = '0'; qMax.max = '60'; qMax.className = 'psed-input psed-num'; qMax.value = String(quiet.proactiveMaxPerHour == null ? 2 : quiet.proactiveMaxPerHour);
    qRow.appendChild(mk('span', 'psed-vs', '从')); qRow.appendChild(qFrom);
    qRow.appendChild(mk('span', 'psed-vs', '到')); qRow.appendChild(qTo);
    qRow.appendChild(mk('span', 'psed-vs', '· 每小时最多')); qRow.appendChild(qMax); qRow.appendChild(mk('span', 'psed-vs', '次'));
    qC.appendChild(qRow);

    // 6. ④ 能力：左边「允许」右边「永远不许」，两列分开（未勾 ≠ 永远不许）
    var capC = section('cap', 4, '她可以做什么', '「派活给别的场景」由壳层硬拦（没勾就真不派、勾了「永远不许」就真不做）；其余项写进每轮人格口径，由她按这条自律');
    navBtn('cap', '能力');
    var cols = mk('div', 'psed-cols');
    var allowBox = mk('div', 'psed-col');
    allowBox.appendChild(mk('div', 'psed-col-t', '允许她做'));
    var denyBox = mk('div', 'psed-col');
    denyBox.appendChild(mk('div', 'psed-col-t', '永远不许'));
    cols.appendChild(allowBox); cols.appendChild(denyBox);
    capC.appendChild(cols);

    var ALLOW_LIST = PET_TOOLS.slice(0, 6);
    var DENY_LIST = PET_TOOLS.slice(6);
    var chkAllow = {};   // 勾 = 允许她做（未勾不再等于「永远不许」）
    var chkDeny = {};    // 勾 = 永远不许（安全底线，跟「允许」互不影响）
    function chk(parent, id, label, on) {
      var w = mk('label', 'psed-check');
      var c = document.createElement('input');
      c.type = 'checkbox'; c.checked = !!on; c.dataset.id = id;
      w.appendChild(c);
      w.appendChild(mk('span', null, label));
      parent.appendChild(w);
      return c;
    }
    var allowNow = (tools.allow || []).slice();
    var denyNow = (tools.deny || []).slice();
    ALLOW_LIST.forEach(function (t) { chkAllow[t[0]] = chk(allowBox, t[0], t[1], allowNow.indexOf(t[0]) >= 0); });
    DENY_LIST.forEach(function (t) { chkDeny[t[0]] = chk(denyBox, t[0], t[1], denyNow.indexOf(t[0]) >= 0); });

    // 7. ⑤ 审批：四类各一行，两列排开
    var apC = section('ap', 5, '什么必须先问你', '「改代码 / 对外发消息」建议保持「先问我」；从 QQ、飞书 来的指令会自动降一级');
    navBtn('ap', '审批');
    var apGrid = mk('div', 'psed-grid2');
    var apSel = {};
    // 值域归一：老配置写 auto / ask，面板存 read / confirm / never —— 两种都认，别显示成错的档位
    function apNorm(v) {
      var x = String(v == null ? 'confirm' : v).toLowerCase();
      if (x === 'never' || x === 'deny' || x === '禁止') return 'never';
      if (x === 'confirm' || x === 'ask' || x === '先问我') return 'confirm';
      return 'read';
    }
    [['read', '只看资料'], ['write_mem', '记下事情'], ['write_code', '改代码 / 仓库'], ['outbound', '对外发消息']].forEach(function (o) {
      var cell = mk('div', 'psed-field');
      cell.appendChild(mk('div', 'psed-fl', o[1]));
      var sel = document.createElement('select');
      sel.className = 'psed-input';
      var cur = apNorm(approval[o[0]]);
      PET_LEVELS.forEach(function (lv) {
        var op = document.createElement('option');
        op.value = lv[0]; op.textContent = lv[1];
        if (cur === lv[0]) op.selected = true;
        sel.appendChild(op);
      });
      apSel[o[0]] = sel;
      cell.appendChild(sel);
      apGrid.appendChild(cell);
    });
    apC.appendChild(apGrid);

    // 8. ⑥ 记忆：三开关 + 一句「写到哪、谁在维护」
    var memC = section('mem', 6, '她怎么记事', '长期的事进 记忆\\，聊过什么进 对话\\，未办的事进 待办；每写完一条自动重建「近期记忆」，开场就带上');
    navBtn('mem', '记忆');
    var memCol = mk('div', 'psed-stack');
    var mLong = chk(memCol, 'm-long', '记住长期的事（你的事、约定、偏好）', memory.writeLongTerm !== false);
    var mDlg = chk(memCol, 'm-dialog', '记下聊过什么（谁来找我、说了什么）', memory.writeDialog !== false);
    var mCfm = chk(memCol, 'm-confirm', '写之前先问我（每条都确认，麻烦但稳；日记 / 周记自动提炼不拦）', !!memory.confirmBeforeWrite);
    memC.appendChild(memCol);
    memC.appendChild(mk('div', 'psed-note', '提示：记忆写入统一走「桌宠 → 记住」工具，写完自动过场景记忆闸门；长任务结束前可以让她跑一次「收尾」把近期摘要重建、旧条目归档。'));

    // 9. ⑦ 场景互通：一行一条「说到这些词 → 交给谁 → 要不要先问」，可加可删
    var rtC = section('rt', 7, '哪句话该交给谁', '你说到左边的词，她就去右边的场景干活；右边只列真实存在的会话，选错了派不进去。认不出会先问你，不会猜');
    navBtn('rt', '场景互通');
    var rtList = mk('div', 'psed-routes');
    rtC.appendChild(rtList);
    function sceneOptions(sel, cur) {
      var opt = document.createElement('option');
      opt.value = ''; opt.textContent = '（选一个场景会话）';
      sel.appendChild(opt);
      var found = false;
      scenes.forEach(function (sc) {
        var o = document.createElement('option');
        o.value = sc.title; o.textContent = sc.scene + ' · ' + sc.title;
        if (sc.title === cur) { o.selected = true; found = true; }
        sel.appendChild(o);
      });
      if (cur && !found) { var o2 = document.createElement('option'); o2.value = cur; o2.textContent = cur + '（当前找不到这个会话）'; o2.selected = true; sel.appendChild(o2); }
    }
    function drawRoutes() {
      rtList.textContent = '';
      if (!rows.length) { rtList.appendChild(mk('div', 'psed-empty', '还没有规则：她听不出该找谁时会直接问你')); }
      rows.forEach(function (row, i) {
        var line = mk('div', 'psed-route');
        var kw = document.createElement('input');
        kw.className = 'psed-input psed-kw'; kw.value = row.keywords.join('，'); kw.placeholder = '关键词，逗号隔开';
        kw.addEventListener('input', function () { rows[i].keywords = kw.value.split(/[，,、\s]+/).filter(Boolean); });
        var sc = document.createElement('select');
        sc.className = 'psed-input psed-sc';
        sceneOptions(sc, row.to);
        sc.addEventListener('change', function () { rows[i].to = sc.value; });
        var lv = document.createElement('select');
        lv.className = 'psed-input psed-lv';
        PET_LEVELS.forEach(function (x) { var o = document.createElement('option'); o.value = x[0]; o.textContent = x[1]; if (x[0] === row.level) o.selected = true; lv.appendChild(o); });
        lv.addEventListener('change', function () { rows[i].level = lv.value; });
        var del = mk('button', 'psed-x', '✕');
        del.title = '删掉这条规则';
        del.addEventListener('click', function () { rows.splice(i, 1); drawRoutes(); });
        line.appendChild(kw); line.appendChild(sc); line.appendChild(lv); line.appendChild(del);
        rtList.appendChild(line);
      });
      var add = mk('button', 'psed-add', '＋ 再加一条');
      add.addEventListener('click', function () { rows.push({ keywords: [], to: '', level: 'confirm' }); drawRoutes(); });
      rtList.appendChild(add);
    }
    drawRoutes();

    // 10. ⑧ 最近派发：只看不改
    var logC = section('log', 8, '最近派了什么活', '每次派发自动记一笔（时间 / 原话 / 交给谁 / 结果 / 耗时），完整日志在 场景记忆\\胡闹的大肥鱼\\派发日志.md');
    navBtn('log', '日志');
    if (!logs.length) logC.appendChild(mk('div', 'psed-empty', '（还没有派过）'));
    else logs.slice(-5).forEach(function (x) { logC.appendChild(mk('div', 'psed-log', String(x).replace(/^-\s*/, ''))); });

    // 10.5 ⑨ 桌面身体：dsh-pet 0.4.9（2026-11-23 起为唯一形象）
    // 只借身体：渲染/动画/物理/气泡由它做；人格、路由、待批准、记忆仍归本场景。
    // 本仓个性化形象（Cubism / 预烘焙动作包）已于 2026-11-23 移除，桌面只用 dsh-pet 原生「蓝毛小女仆」。
    var bodyC = section('body', 9, '桌面身体（dsh-pet 0.4.9）',
      '桌面形象由 dsh-pet 原生形象渲染；工作台默认把 main 当「胡闹的大肥鱼」的皮肤，dsh-pet 自己的多宠保留；显示位置有「仅工作台 / 桌面小窗 / 不显示」三档（仅工作台 = 只在本工作台窗口聚焦时出现）。右键选了「都不」后，本段两个按钮可恢复，形象弹窗里也能改。额外宠物在 dsh-pet 设置页管理。默认由外壳托管独立模式（不需要引擎装插件）；保存后自动重启身体。人格、路由、待批准、记忆仍归本场景。素材许可见 说明\\第三方素材署名.md');
    navBtn('body', '桌面身体');
    var bCfg = s.body || {};
    var bOn = chk(bodyC, 'b-enable', '启用桌面身体（桌面常驻；不影响人格派发）', bCfg.enabled !== false);

    // 启动方式：壳托管独立模式（默认，不需要引擎装插件）/ 引擎插件模式（profile 里装了 dsh-pet 才选）
    var bModeWrap = mk('div', 'psed-field');
    bModeWrap.appendChild(mk('div', 'psed-fl', '启动方式'));
    var bMode = document.createElement('select');
    bMode.className = 'psed-input';
    [['standalone', '壳托管（独立模式，推荐）'], ['engine', '引擎插件（要引擎 profile 装 dsh-pet）']].forEach(function (x) {
      var op = document.createElement('option');
      op.value = x[0]; op.textContent = x[1];
      if (String(bCfg.mode || 'standalone') === x[0]) op.selected = true;
      bMode.appendChild(op);
    });
    bModeWrap.appendChild(bMode);
    bodyC.appendChild(bModeWrap);

    var bPortWrap = mk('div', 'psed-field');
    bPortWrap.appendChild(mk('div', 'psed-fl', '独立模式端口（0 / 留空 = 机器配置默认口，被占用会自动往后顺延）'));
    var bPort = document.createElement('input');
    bPort.className = 'psed-input';
    bPort.type = 'number'; bPort.min = '0'; bPort.max = '65535';
    bPort.value = String(Number(bCfg.port) || 0);
    bPortWrap.appendChild(bPort);
    bodyC.appendChild(bPortWrap);

    var bPetWrap = mk('div', 'psed-field');
    bPetWrap.appendChild(mk('div', 'psed-fl', '宠物 id（默认 main；工作台只把这一只当她的皮肤）'));
    var bPet = document.createElement('input');
    bPet.className = 'psed-input';
    bPet.value = String(bCfg.pet || 'main');
    bPet.maxLength = 40;
    bPet.placeholder = 'main';
    bPetWrap.appendChild(bPet);
    bodyC.appendChild(bPetWrap);

    // 恢复入口：右键「显示位置 → 都不」后桌宠和右键菜单一起消失，必须有一块不依赖桌宠的界面能拉回来。
    // 数据面复用 pet:appearance-set（只改 display，写前留 .before-appearance，改完自动重启身体）。
    var bShowWrap = mk('div', 'psed-field');
    bShowWrap.appendChild(mk('div', 'psed-fl', '桌宠显示（右键选了「都不」后在这里恢复；上面「启用桌面身体」要勾着）'));
    var bShowRow = mk('div', 'psed-row');
    function restoreDisplayBtn(display, label, doneText, alreadyText) {
      var btn = mk('button', 'psed-add', label);
      btn.type = 'button';
      btn.title = display === 'web'
        ? '只在本工作台窗口聚焦时显示；切到别的应用约 0.3 秒后隐藏，最小化 / 关闭立即隐藏'
        : '任何应用在前台都显示桌面小窗';
      btn.addEventListener('click', function () {
        if (typeof api.appearanceSet !== 'function') { toast('主进程 / preload 还是旧的，重启一次工作台', true); return; }
        btn.disabled = true;
        Promise.resolve(api.appearanceSet({ display: display })).then(function (r) {
          btn.disabled = false;
          r = r || {};
          if (r.ok === false) { toast('切换失败：' + (r.error || '未知原因'), true); return; }
          toast(r.changed ? (doneText + (r.restarted ? '，身体已重启' : '')) : alreadyText);
        }).catch(function (e) { btn.disabled = false; toast('切换失败：' + String((e && e.message) || e), true); });
      });
      return btn;
    }
    bShowRow.appendChild(restoreDisplayBtn('desktop', '显示桌面小窗', '已恢复桌面小窗', '当前已经是桌面小窗'));
    bShowRow.appendChild(restoreDisplayBtn('web', '仅工作台显示', '已切到仅工作台', '当前已经是仅工作台'));
    bShowWrap.appendChild(bShowRow);
    bShowWrap.appendChild(mk('div', 'psed-note', '「仅工作台」= 只在工作台窗口聚焦时出现；切到别的应用约 0.3 秒后隐藏，最小化 / 关闭立即隐藏。'));
    bodyC.appendChild(bShowWrap);

    // 人格 / 关系同步：工作台是唯一人格源，dsh-pet 只接 name + whisperPrompt；
    // 关系档位 / 熟悉 / 好感 / 情绪是内部状态，写进同一份 prompt，不要求 dsh-pet 自己存关系。
    var personaStat = mk('div', 'psed-note', '人格同步：读取中…');
    bodyC.appendChild(mk('div', 'psed-fl', '人格与关系（工作台人格 → 桌面身体）'));
    bodyC.appendChild(personaStat);

    var bBaseWrap = mk('div', 'psed-field');
    bBaseWrap.appendChild(mk('div', 'psed-fl', '接口基址（只在「引擎插件」方式用；留空 = DSH 端口 + /dsh-pet-7340）'));
    var bBase = document.createElement('input');
    bBase.className = 'psed-input';
    bBase.value = String(bCfg.base || '');
    bBase.placeholder = 'http://127.0.0.1:＜DSH端口＞/dsh-pet-7340';
    bBaseWrap.appendChild(bBase);
    bodyC.appendChild(bBaseWrap);
    // 跟着方式切：独立模式只有端口有意义，引擎插件只有基址有意义（避免填错地方还以为生效）
    function syncBodyMode() {
      var stand = bMode.value !== 'engine';
      bPort.disabled = !stand;
      bBase.disabled = stand;
      // 两种方式都允许选宠物 id；默认 main，多宠时可选另一只接工作台状态
      bPortWrap.style.opacity = stand ? '' : '.55';
      bBaseWrap.style.opacity = stand ? '.55' : '';
      bPetWrap.style.opacity = '';
    }
    bMode.addEventListener('change', syncBodyMode);
    syncBodyMode();

    var bAuto = chk(bodyC, 'b-auto', '进程意外退出时自动拉起（连续 5 次起不来就停）', bCfg.autoRestart !== false);

    // 社交通道联动：只回显新消息（不生成、不发送、不占身体 TTS）
    var seCfg = s.socialEcho || {};
    bodyC.appendChild(mk('div', 'psed-fl', '社交通道联动（桌面气泡）'));
    var seOn = chk(bodyC, 'se-on', 'QQ / 微信 / 飞书新消息冒个泡（私聊默认，群聊只 @）', seCfg.enabled !== false);
    var seGroups = chk(bodyC, 'se-groups', '群聊也回显（进站只对带 @ 的，避免刷屏）', !!seCfg.groups);
    var seOut = chk(bodyC, 'se-out', '她发出去的回复也回显（前缀「她 →」；只代表已交付通道，不代表发送成功）', !!seCfg.outgoing);
    var seMaxWrap = mk('div', 'psed-field');
    seMaxWrap.appendChild(mk('div', 'psed-fl', '每分钟最多几条（默认 6）'));
    var seMax = document.createElement('input');
    seMax.className = 'psed-input';
    seMax.type = 'number'; seMax.min = '1'; seMax.max = '30';
    seMax.value = String(Number(seCfg.maxPerMinute) || 6);
    seMaxWrap.appendChild(seMax);
    bodyC.appendChild(seMaxWrap);

    function bodyStatText(st) {
      st = st || {};
      var ok = st.available === true;
      var proc = st.proc || null;
      var parts = ['桌面身体状态：' + (ok ? '已就绪' : (st.available === false ? '未就绪' : '还没探过'))];
      if (st.mode) parts.push('方式 ' + (st.mode === 'standalone' ? '壳托管' : '引擎插件'));
      if (proc && proc.running) parts.push('进程 pid ' + (proc.pid || '?') + ' · 端口 ' + (proc.port || '?') + (proc.adopted ? '（借用已在跑的实例）' : ''));
      else if (proc && proc.lastError) parts.push('进程：' + proc.lastError);
      if (st.lastState) parts.push('上一帧 ' + st.lastState + (st.lastTask ? '（' + st.lastTask + '）' : ''));
      if (st.lastError) parts.push(st.lastError);
      if (st.social) {
        var se = st.social;
        parts.push('社交回显 ' + (se.running ? '开' : '关') + (se.lastEvent ? '（最近：' + String(se.lastEvent.text || '').slice(0, 40) + '）' : ''));
      }
      if (proc && proc.version) parts.push('dsh-pet@' + proc.version);
      return parts.join(' · ');
    }

    function personaStatText(st) {
      st = st || {};
      var last = st.last || {};
      var rel = st.relation || {};
      var parts = ['人格同步：' + (last.ok ? '已同步' : ('未同步' + (last.reason ? '（' + last.reason + '）' : '')))];
      if (st.personaName) parts.push('人格「' + st.personaName + '」' + (st.selfName ? '（自称 ' + st.selfName + '）' : ''));
      if (rel.owner) parts.push('主人 ' + rel.owner + (rel.stage ? ' / ' + rel.stage : ''));
      if (Number.isFinite(rel.familiarity) || Number.isFinite(rel.affinity)) {
        parts.push('熟悉 ' + (Number.isFinite(rel.familiarity) ? rel.familiarity : '?') + ' · 好感 ' + (Number.isFinite(rel.affinity) ? rel.affinity : '?'));
      }
      if (rel.mood) parts.push('情绪 ' + rel.mood);
      if (last.at) parts.push('上次 ' + new Date(last.at).toLocaleTimeString('zh-CN'));
      if (last.file) parts.push(String(last.file).split('\\').pop() || last.file);
      if (st.proactive) parts.push('主动档 ' + st.proactive);
      return parts.join(' · ');
    }

    var personaStatEl = personaStat;
    function refreshPersonaStatus() {
      if (!api.bodyPersonaStatus) { personaStatEl.textContent = '人格同步：主进程/preload 是旧版，重启一次工作台'; return; }
      Promise.resolve(api.bodyPersonaStatus()).then(function (st) {
        personaStatEl.textContent = personaStatText(st);
      }).catch(function (e) {
        personaStatEl.textContent = '人格同步：读取失败 ' + String((e && e.message) || e);
      });
    }

    var bStat = mk('div', 'psed-note', '桌面身体状态：读取中…');
    var bProbe = mk('button', 'psed-add', '探一下');
    bProbe.title = '只读 GET /state，检查进程 / 插件与桌面 helper 在不在';
    bProbe.addEventListener('click', function () {
      if (!api.bodyStatus) { toast('主进程/preload 还是旧的，重启一次工作台', true); return; }
      bStat.textContent = '桌面身体状态：探测中…';
      Promise.resolve(api.bodyStatus()).then(function (st) {
        bStat.textContent = bodyStatText(st);
      }).catch(function (e) { bStat.textContent = '桌面身体状态：探测失败 ' + String((e && e.message) || e); });
    });
    var bOpen = mk('button', 'psed-add', '打开设置页');
    bOpen.title = '用带凭据的地址打开 dsh-pet 设置 / 对话；直接开裸地址会报 chat HTTP 403';
    bOpen.addEventListener('click', function () {
      if (!api.bodyOpenSettings) { toast('主进程/preload 还是旧的，重启一次工作台', true); return; }
      bOpen.disabled = true;
      Promise.resolve(api.bodyOpenSettings()).then(function (r) {
        bOpen.disabled = false;
        r = r || {};
        if (r.ok === false) { toast('打不开设置页：' + (r.error || '未知原因'), true, 8000); return; }
        toast('已用带凭据的地址打开；设置页的「对话」可用');
      }).catch(function (e) {
        bOpen.disabled = false;
        toast('打不开设置页：' + String((e && e.message) || e), true, 8000);
      });
    });
    var bRestart = mk('button', 'psed-add', '重启身体');
    bRestart.title = '按当前方式 / 端口重拉一次（换端口或进程卡住时用，不用重启整壳）';    bRestart.addEventListener('click', function () {
      if (!api.bodyRestart) { toast('主进程/preload 还是旧的，重启一次工作台', true); return; }
      bRestart.disabled = true;
      bStat.textContent = '桌面身体状态：正在重启…';
      Promise.resolve(api.bodyRestart()).then(function (r) {
        bRestart.disabled = false;
        if (!r || r.ok === false) { toast('重启失败：' + ((r && r.error) || '未知原因'), true, 8000); bStat.textContent = '桌面身体状态：重启失败'; return; }
        toast('已按当前设置重启');
        return Promise.resolve(api.bodyStatus ? api.bodyStatus() : null).then(function (st) { if (st) bStat.textContent = bodyStatText(st); });
      }).catch(function (e) { bRestart.disabled = false; toast('重启失败：' + String((e && e.message) || e), true, 8000); });
    });
    var bCheck = mk('button', 'psed-add', '体检');
    bCheck.title = '只读检查源码 / 依赖 / 素材 / Node / Electron / 配置，不启动进程';
    bCheck.addEventListener('click', function () {
      if (!api.bodyCheck) { toast('主进程/preload 还是旧的，重启一次工作台', true); return; }
      bStat.textContent = '桌面身体状态：体检中…';
      Promise.resolve(api.bodyCheck()).then(function (c) {
        c = c || {};
        var bad = (c.reasons || []);
        bStat.textContent = '桌面身体体检：' + (c.ok ? '全部通过' : ('有 ' + bad.length + ' 项不过：' + bad.join('；')));
        if (!c.ok) toast('桌面身体体检不过：' + bad.join('；'), true, 12000);
        else toast('桌面身体体检通过（dsh-pet@' + (c.version || '?') + '）');
      }).catch(function (e) { bStat.textContent = '桌面身体体检：失败 ' + String((e && e.message) || e); });
    });

    var bSay = mk('button', 'psed-add', '让她说一句');
    bSay.title = '只搬运文本，不生成；用于验证气泡与锁';
    bSay.addEventListener('click', function () {
      if (!api.bodySay) { toast('主进程/preload 还是旧的，重启一次工作台', true); return; }
      Promise.resolve(api.bodySay({ text: '我是大肥鱼，先借这套身体用一下。', duration: 10000, anim: true, speak: false }))
        .then(function (r) { if (!r || r.ok === false) toast('没说出来：' + ((r && r.reason) || '未知原因'), true); })
        .catch(function (e) { toast('没说出来：' + String((e && e.message) || e), true); });
    });
    var bPersona = mk('button', 'psed-add', '同步人格与关系');
    bPersona.title = '把工作台人格（persona）+ 当前关系档位 / 熟悉 / 好感 / 情绪重写进 dsh-pet 的 whisperPrompt，然后重启身体';
    bPersona.addEventListener('click', function () {
      if (!api.bodyPersonaSync) { toast('主进程/preload 还是旧的，重启一次工作台', true); return; }
      bPersona.disabled = true;
      personaStatEl.textContent = '人格同步：正在写入…';
      Promise.resolve(api.bodyPersonaSync()).then(function (r) {
        bPersona.disabled = false;
        r = r || {};
        if (r.ok === false) {
          personaStatEl.textContent = '人格同步：失败 ' + (r.reason || r.error || '未知原因');
          toast('人格同步失败：' + (r.reason || r.error || '未知原因'), true, 8000);
          return;
        }
        toast((r.changed ? '人格与关系已同步' : '人格已是最新') + (r.restarted ? '，身体重启了' : '（身体未启用，未重启）'));
        refreshPersonaStatus();
      }).catch(function (e) {
        bPersona.disabled = false;
        personaStatEl.textContent = '人格同步：失败 ' + String((e && e.message) || e);
        toast('人格同步失败：' + String((e && e.message) || e), true, 8000);
      });
    });
    var bBtns = mk('div', 'psed-row');
    bBtns.appendChild(bOpen); bBtns.appendChild(bProbe); bBtns.appendChild(bRestart); bBtns.appendChild(bCheck); bBtns.appendChild(bSay); bBtns.appendChild(bPersona);
    bodyC.appendChild(bBtns);
    refreshPersonaStatus();

    // 10.6 语音：dsh-pet 自带 TTS（BreezeBlue 先不混进来，避免和 QQ 语音共用一份 key）
    var voiceCtl = null;
    if (typeof api.voiceGet === 'function') {
      bodyC.appendChild(mk('div', 'psed-fl', '语音播报（dsh-pet 自带 TTS）'));
      var vOn = chk(bodyC, 'v-enable', '启用语音（关掉 = 只显示气泡，不念）', voice0.enabled === true);
      var vNameWrap = mk('div', 'psed-field');
      vNameWrap.appendChild(mk('div', 'psed-fl', '音色 id（edge/zh-CN-XiaoyiNeural 等，见 dsh-pet 的设置页）'));
      var vName = document.createElement('input');
      vName.className = 'psed-input';
      vName.value = String(voice0.name || 'edge/zh-CN-XiaoyiNeural');
      vName.maxLength = 80;
      vName.placeholder = 'edge/zh-CN-XiaoyiNeural';
      vNameWrap.appendChild(vName);
      bodyC.appendChild(vNameWrap);
      var vVolWrap = mk('div', 'psed-field');
      vVolWrap.appendChild(mk('div', 'psed-fl', '音量（0–1）'));
      var vVol = document.createElement('input');
      vVol.className = 'psed-input';
      vVol.type = 'number';
      vVol.min = '0'; vVol.max = '1'; vVol.step = '0.1';
      vVol.value = String(Number.isFinite(Number(voice0.volume)) ? Number(voice0.volume) : 1);
      vVolWrap.appendChild(vVol);
      bodyC.appendChild(vVolWrap);
      var vNotify = chk(bodyC, 'v-notify', '任务完成 / 出错 / 等你确认时念一句', voice0.notify === true);
      var vTodo = chk(bodyC, 'v-todo', '待办提醒时念一句', voice0.todo === true);
      var vBtns = mk('div', 'psed-row');
      var vTest = mk('button', 'psed-add', '试听一句');
      vTest.title = '让桌面身体用当前 TTS 念一句；只验证语音链路，不生成内容';
      vTest.addEventListener('click', function () {
        if (!api.voiceTest) { toast('主进程/preload 还是旧的，重启一次工作台', true); return; }
        vTest.disabled = true;
        Promise.resolve(api.voiceTest({ text: '我是大肥鱼，语音已经接上了。' })).then(function (r) {
          vTest.disabled = false;
          if (!r || r.ok === false) toast('试听失败：' + ((r && (r.reason || r.error)) || '未知原因'), true);
          else toast('已发给她，听一下桌面气泡');
        }).catch(function (e) { vTest.disabled = false; toast('试听失败：' + String((e && e.message) || e), true); });
      });
      vBtns.appendChild(vTest);
      bodyC.appendChild(vBtns);
      bodyC.appendChild(mk('div', 'psed-note', '语音配置写回 dsh-pet 的 main-config.jsonc；系统通知已统一到工作台顶栏。'));
      voiceCtl = { on: vOn, name: vName, vol: vVol, notify: vNotify, todo: vTodo };
    } else {
      bodyC.appendChild(mk('div', 'psed-note', '语音开关没接上：主进程/preload 还是旧的，重启一次工作台。'));
    }

    bodyC.appendChild(bStat);
    if (api.bodyStatus) {
      Promise.resolve(api.bodyStatus()).then(function (st) {
        bStat.textContent = bodyStatText(st);
      }).catch(function () { bStat.textContent = '桌面身体状态：读取失败（不影响保存）'; });
    }


    // 11. 底部：保存 / 取消 / 恢复默认（恢复默认不动路由表，避免冲掉人自建的规则）
    var foot = mk('div', 'psed-foot');
    var hint = mk('div', 'psed-fh', '参数存在本机，不进仓库；保存后下一轮对话即生效');
    var cancel = mk('button', 'psed-btn', '取消');
    var save = mk('button', 'psed-btn is-primary', '保存');
    var reset = mk('button', 'psed-btn', '恢复默认');
    reset.title = '只重置上面的开关与时段，保留你自建的场景路由';
    var undoSave = mk('button', 'psed-btn', '恢复上一版');
    undoSave.title = '把 设置.json 换回上一次保存前的那一版（人格卡 / 审批 / 免打扰一起回去；再点一次可换回来）';
    undoSave.addEventListener('click', function () {
      if (!api.settingsRestoreBackup) { toast('恢复上一版没接上：主进程/preload 还是旧的，重启一次工作台', true); return; }
      var sure = true;
      try { sure = window.confirm('把设置换回上一版？当前这版会留成 .prev，再点一次可换回来。'); } catch (e) { wbWarn(e) }
      if (!sure) return;
      undoSave.disabled = true;
      Promise.resolve(api.settingsRestoreBackup()).then(function (rr) {
        if (!rr || rr.ok === false) { undoSave.disabled = false; toast('恢复上一版失败：' + ((rr && rr.error) || '未知原因'), true); return; }
        toast('已恢复上一版设置', false);
        close();
        try { if (typeof window.openPetSettings === 'function') window.openPetSettings(); } catch (e) { wbWarn(e) }
      }).catch(function (e) { undoSave.disabled = false; toast('恢复上一版失败：' + String((e && e.message) || e), true); });
    });
    foot.appendChild(hint); foot.appendChild(undoSave); foot.appendChild(reset); foot.appendChild(cancel); foot.appendChild(save);
    dlg.appendChild(foot);

    function collect() {
      var allow = [], deny = [];
      Object.keys(chkAllow).forEach(function (k) { if (chkAllow[k].checked) allow.push(k); });
      Object.keys(chkDeny).forEach(function (k) { if (chkDeny[k].checked) deny.push(k); });
      // 上限只收 0..max 的整数：手输 9999 也落成 500，别把提示词撑爆
      var sgNum = function (k, max) {
        var v = Math.round(Number(sgBox[k].value));
        if (!isFinite(v) || v < 0) v = 0;
        return Math.min(max, v);
      };
      return {
        persona: {
          name: (pName.value || '胡闹的大肥鱼').trim(),
          selfName: (sName.value || '饭团').trim(),
          identity: pcBox.identity.value.trim(),
          personality: pcBox.personality.value.trim(),
          speech: pcBox.speech.value.trim(),
          reactions: pcBox.reactions.value.trim(),
          counterExamples: pcBox.counterExamples.value.trim(),
          care: pcBox.care.value.trim(),
          never: pcBox.never.value.trim(),
          proactive: actCur,
          // 只发这 5 个上限，其余（scope / fallback / maxPartChars）靠深合并保留
          styleGuard: {
            maxChars: sgNum('maxChars', 500),
            maxSentences: sgNum('maxSentences', 10),
            maxQuestions: sgNum('maxQuestions', 5),
            maxExclamations: sgNum('maxExclamations', 5),
            maxSegments: sgNum('maxSegments', 6)
          }
        },
        tools: { allow: allow, deny: deny },
        approval: { read: apSel.read.value, write_mem: apSel.write_mem.value, write_code: apSel.write_code.value, outbound: apSel.outbound.value },
        quiet: { from: (qFrom.value || '23:30'), to: (qTo.value || '08:00'), proactiveMaxPerHour: Math.max(0, Number(qMax.value) || 0) },
        speak: { delivery: spkCur },
        body: {
          enabled: !!bOn.checked, kind: 'dsh-pet',
          mode: (bMode.value === 'engine' ? 'engine' : 'standalone'),
          pet: (bPet.value || 'main').trim() || 'main',
          base: (bBase.value || '').trim(),
          port: Math.max(0, Math.min(65535, Number(bPort.value) || 0)),
          autoRestart: !!bAuto.checked
        },
        socialEcho: {
          enabled: !!seOn.checked,
          groups: !!seGroups.checked,
          outgoing: !!seOut.checked,
          maxPerMinute: Math.max(1, Math.min(30, Number(seMax.value) || 6))
        },
        memory: { writeLongTerm: mLong.checked, writeDialog: mDlg.checked, confirmBeforeWrite: mCfm.checked },
        routes: rows.filter(function (x) { return x.keywords.length && x.to; }).map(function (x) { return { keywords: x.keywords, to: x.to, level: x.level }; })
      };
    }

    function close() {
      try { mask.remove(); } catch (e) { wbWarn(e) }
      document.removeEventListener('keydown', onEsc, true);
    }
    function onEsc(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }

    closeBtn.addEventListener('click', close);
    cancel.addEventListener('click', close);
    mask.addEventListener('click', function (e) { if (e.target === mask) close(); });
    document.addEventListener('keydown', onEsc, true);

    reset.addEventListener('click', function () {
      var sure = true;
      try { sure = window.confirm('恢复默认？会重置主动性、免打扰、允许项、审批和记忆开关；你自建的场景路由会保留。'); } catch (e) { wbWarn(e) }
      if (!sure) return;
      Promise.resolve(api.settingsSet({ persona: { proactive: 'low' }, tools: { allow: ['scene_memory_read', 'memory_recall', 'memory_write', 'dispatch', 'receipt', 'file_read'], deny: ['shell', 'git_push', 'http_post'] },
        approval: { read: 'read', write_mem: 'read', write_code: 'confirm', outbound: 'confirm' },
        quiet: { from: '23:30', to: '08:00', proactiveMaxPerHour: 2 },
        memory: { writeLongTerm: true, writeDialog: true, confirmBeforeWrite: false }
      })).then(function (rr) {
        if (!rr || rr.ok === false) { toast('恢复默认失败：' + ((rr && rr.error) || '未知原因'), true); return; }
        toast('已恢复默认参数（路由表保留）', false);
        close();
        try { if (typeof window.openPetSettings === 'function') window.openPetSettings(); } catch (e) { wbWarn(e) }
      }).catch(function (e) { toast('恢复默认失败：' + String((e && e.message) || e), true); });
    });

    save.addEventListener('click', function () {
      var patch = collect();
      if (!patch.routes.length) toast('路由表是空的：她以后听不出该找谁（可以先留一条再保存）', true, 6000);
      save.disabled = true;
      var vSave = (voiceCtl && typeof api.voiceSet === 'function')
        ? Promise.resolve(api.voiceSet({
            enabled: !!voiceCtl.on.checked,
            name: (voiceCtl.name.value || '').trim(),
            volume: Number(voiceCtl.vol.value) || 0,
            notify: !!voiceCtl.notify.checked,
            todo: !!voiceCtl.todo.checked,
            notificationsEnabled: false
          })).catch(function (e) { return { ok: false, reason: String((e && e.message) || e) }; })
        : Promise.resolve({ ok: true, skipped: true });
      Promise.all([Promise.resolve(api.settingsSet(patch)), vSave]).then(function (rs) {
        save.disabled = false;
        var rr = rs[0], vr = rs[1];
        if (!rr || rr.ok === false) { toast('保存失败：' + ((rr && rr.error) || '未知原因'), true); return; }
        if (vr && vr.ok === false) toast('基础参数已保存；语音没写进 dsh-pet：' + ((vr.reason || vr.error) || '未知原因'), true, 8000);
        else toast('已保存：' + patch.routes.length + ' 条路由 / 允许 ' + patch.tools.allow.length + ' 项工具' + (vr && vr.ok && !vr.skipped ? ' / 语音已同步' : ''), false);
        close();
      }).catch(function (e) { save.disabled = false; toast('保存失败：' + String((e && e.message) || e), true); });
    });

    mask.appendChild(dlg);
    document.body.appendChild(mask);
    // 4. 指定分区打开（派发台账的「审批设置」按钮用）：等首次布局落定再滚到目标段
    if (secKey && jumpMap[secKey]) {
      setTimeout(function () { try { jumpMap[secKey].scrollIntoView({ block: 'start' }); } catch (e) { wbWarn(e) } }, 0);
    }
    return null;
  });
};

/* ══════════════════════════════════════════════════════════════════
   桌宠形象（2026-11-27）· 右侧「形象」按钮
   目标：所有可观察到的形象 / 身体配置都在一张面板里摊开，不再只藏在
   main-config.jsonc 或 dsh-pet 自己的设置页里；基础外观可直接改，
   高级字段 / 原始 JSON 全部只读展示，改不了的也让人看见值。
   数据面：window.app.pet.appearanceGet / appearanceSet（主进程 pet:appearance-*）。
   ══════════════════════════════════════════════════════════════════ */
window.openPetAppearance = function () {
  var api = window.app && window.app.pet;
  function toast(msg, bad, ms) {
    try { if (typeof window.__tbsToast === 'function') window.__tbsToast(msg, !!bad, ms || (bad ? 8000 : 3000)); } catch (e) { wbWarn(e); }
  }
  if (!api || typeof api.appearanceGet !== 'function') {
    toast('形象面板没接上：主进程 / preload 还是旧的，重启一次工作台', true);
    return Promise.resolve(null);
  }
  function mk(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function displayText(v) {
    // 工作台把 web 复用为「仅工作台」：工作台窗口聚焦时显示，切到别的应用 / 最小化自动隐藏。
    if (v === 'web') return '仅工作台（不在前台时隐藏）';
    if (v === 'both') return '桌面小窗（历史配置 both）';
    return { desktop: '桌面小窗', none: '不显示' }[v] || String(v || '未设置');
  }
  function jsonText(v) {
    try { return JSON.stringify(v == null ? null : v); } catch (e) { return String(v); }
  }
  function addField(parent, label, input, hint) {
    var wrap = mk('div', 'psed-field');
    wrap.appendChild(mk('div', 'psed-fl', label));
    wrap.appendChild(input);
    if (hint) wrap.appendChild(mk('div', 'psed-note', hint));
    parent.appendChild(wrap);
    return wrap;
  }
  function addCheck(parent, label, checked, hint) {
    var lab = mk('label', 'psed-check');
    var box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = !!checked;
    lab.appendChild(box);
    lab.appendChild(mk('span', '', label));
    parent.appendChild(lab);
    if (hint) parent.appendChild(mk('div', 'psed-note', hint));
    return box;
  }
  function section(title, hint) {
    var sec = mk('div', 'psed-sec');
    var hdr = mk('div', 'psed-hdr');
    var tw = mk('div', 'psed-hdrtx');
    tw.appendChild(mk('div', 'psed-hdr-t', title));
    if (hint) tw.appendChild(mk('div', 'psed-hdr-h', hint));
    hdr.appendChild(tw);
    sec.appendChild(hdr);
    return sec;
  }
  function kv(parent, label, value) {
    var row = mk('div', 'pa-kv');
    row.appendChild(mk('span', 'pa-k', label));
    row.appendChild(mk('span', 'pa-v', value == null || value === '' ? '—' : String(value)));
    parent.appendChild(row);
    return row;
  }

  return Promise.resolve(api.appearanceGet()).then(function (d) {
    d = d || {};
    if (d.ok === false) {
      toast('读取形象配置失败：' + (d.error || '未知原因'), true);
      return null;
    }
    var body = d.body || {};
    var pet = d.pet || null;
    var globals = d.globals || {};
    var proc = d.proc || {};
    var runtime = d.runtime || {};
    var font = globals.font || { family: 'candy', size: 21, followPet: true };
    var pos = (pet && pet.position) || { corner: 'top-right', marginX: 24, marginY: 100 };

    // 1. 外壳：遮罩 + 对话框 + 标题栏
    var mask = mk('div', 'psed-mask');
    var dlg = mk('div', 'psed-dlg pa-dlg');
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-label', '桌宠形象');
    var head = mk('div', 'psed-head');
    var hw = mk('div', 'psed-hw');
    hw.appendChild(mk('div', 'psed-title', '桌宠形象'));
    hw.appendChild(mk('div', 'psed-sub',
      (pet ? pet.name + '（' + pet.id + '）' : (body.pet || 'main')) +
      ' · 当前宠物 / 位置 / 尺寸 / 字体 / 物理 / 多宠 / 原始配置都在这里'));
    var close = mk('button', 'psed-x', '✕');
    close.type = 'button';
    close.title = '关闭';
    head.appendChild(hw);
    head.appendChild(close);
    dlg.appendChild(head);

    var bodyEl = mk('div', 'psed-body');
    var secs = mk('div', 'psed-secs');
    bodyEl.appendChild(secs);
    dlg.appendChild(bodyEl);

    // 2. 当前形象（可直接改）
    var shape = section('形象（当前宠物）',
      '只改这只宠物的显示方式、尺寸、位置和固定开关；保存后按当前方式重启身体一次。人格 / 台词不在这里改。');
    if (!pet) {
      shape.appendChild(mk('div', 'psed-note', 'main-config.jsonc 里找不到 body.pet=' + (body.pet || 'main') + '，先检查配置或换宠物 id。'));
    } else {
      var dispWrap = mk('div', 'psed-field');
      dispWrap.appendChild(mk('div', 'psed-fl', '显示方式（display）'));
      var disp = document.createElement('select');
      disp.className = 'psed-input';
      [['web', '仅工作台（不在前台时隐藏）'], ['desktop', '桌面小窗（任何应用前台都显示）'], ['none', '不显示']].forEach(function (x) {
        var op = document.createElement('option');
        op.value = x[0]; op.textContent = x[1];
        if (pet.display === x[0]) op.selected = true;
        disp.appendChild(op);
      });
      dispWrap.appendChild(disp);
      shape.appendChild(dispWrap);

      var size = document.createElement('input');
      size.className = 'psed-input';
      size.type = 'number'; size.min = '80'; size.max = '2000';
      size.value = String(pet.size || 462);
      addField(shape, '窗口尺寸（px）', size, '桌面透明窗始终按这个像素宽度；80–2000。');

      var pct = document.createElement('input');
      pct.className = 'psed-input';
      pct.type = 'number'; pct.min = '1'; pct.max = '150';
      pct.value = pet.sizePercent == null ? '' : String(pet.sizePercent);
      pct.placeholder = '空 = 不设置';
      addField(shape, '网页占屏宽（%，可空）', pct, '只作用于浏览器半侧；空 = dsh-pet 默认（约 20%）。');

      var posRow = mk('div', 'pa-grid3');
      var cornerWrap = mk('div', 'psed-field');
      cornerWrap.appendChild(mk('div', 'psed-fl', '初始角落'));
      var corner = document.createElement('select');
      corner.className = 'psed-input';
      [['top-left', '左上'], ['top-right', '右上'], ['bottom-left', '左下'], ['bottom-right', '右下']].forEach(function (x) {
        var op = document.createElement('option');
        op.value = x[0]; op.textContent = x[1];
        if (pos.corner === x[0]) op.selected = true;
        corner.appendChild(op);
      });
      cornerWrap.appendChild(corner);
      posRow.appendChild(cornerWrap);
      var mxWrap = mk('div', 'psed-field');
      mxWrap.appendChild(mk('div', 'psed-fl', '横向边距（marginX）'));
      var mx = document.createElement('input');
      mx.className = 'psed-input'; mx.type = 'number'; mx.min = '0'; mx.max = '5000';
      mx.value = String(Number(pos.marginX) || 0);
      mxWrap.appendChild(mx);
      posRow.appendChild(mxWrap);
      var myWrap = mk('div', 'psed-field');
      myWrap.appendChild(mk('div', 'psed-fl', '纵向边距（marginY）'));
      var my = document.createElement('input');
      my.className = 'psed-input'; my.type = 'number'; my.min = '0'; my.max = '5000';
      my.value = String(Number(pos.marginY) || 0);
      myWrap.appendChild(my);
      posRow.appendChild(myWrap);
      shape.appendChild(posRow);

      var fixed = addCheck(shape, '固定位置（fixedEnabled：随机链不抽转向 / 移动）', pet.fixedEnabled,
        '只影响随机动作；右键点播、拖拽、动作树照常。');
      shape.appendChild(mk('div', 'psed-note',
        '当前：显示 ' + displayText(pet.display) + ' · 尺寸 ' + pet.size + 'px' +
        (pet.sizePercent != null ? ' · 网页占屏宽 ' + pet.sizePercent + '%' : ' · 网页占屏宽未设置') +
        ' · 角落 ' + (pos.corner || '未设置') + '（' + pos.marginX + ',' + pos.marginY + '）' +
        ' · 固定 ' + (pet.fixedEnabled ? '开' : '关')));
    }

    // 3. 工作台托管：只读展示 + 快捷动作
    var host = section('工作台托管（只读）',
      '壳用独立模式拉 dsh-pet；这里展示工作台设置、进程和运行端口。改方式 / 端口 / 宠物 id 去「人格」设置，保存后会自动重启。');
    var hostGrid = mk('div', 'pa-kvbox');
    kv(hostGrid, '启用身体', body.enabled ? '开' : '关');
    kv(hostGrid, '身体类型（kind）', body.kind || 'dsh-pet');
    kv(hostGrid, '启动方式', body.mode === 'engine' ? '引擎插件' : '壳托管（独立模式）');
    kv(hostGrid, '独立端口', body.port || '—');
    kv(hostGrid, '宠物 id（body.pet）', body.pet || 'main');
    kv(hostGrid, '接口基址（engine）', body.base || '空（按 DSH 端口）');
    kv(hostGrid, '自动拉起', body.autoRestart ? '开' : '关');
    kv(hostGrid, '进程', proc.running ? ('运行中 · pid ' + (proc.pid || '?') + ' · 端口 ' + (proc.port || '?')) : ('未运行' + (proc.lastError ? ' · ' + proc.lastError : '')));
    kv(hostGrid, 'dsh-pet 版本', proc.version || '—');
    kv(hostGrid, '运行实例', runtime.pid ? ('pid ' + runtime.pid + ' · 端口 ' + (runtime.port || '?')) : '未检测到');
    kv(hostGrid, '配置文件', d.file || '—');
    kv(hostGrid, '上次修改', d.updateAt ? new Date(d.updateAt).toLocaleString('zh-CN') : '—');
    host.appendChild(hostGrid);
    var hostBtns = mk('div', 'psed-row');
    var bOpen = mk('button', 'psed-add', '打开 dsh-pet 设置页');
    bOpen.type = 'button';
    bOpen.title = '带 token 的完整设置页；高级 AI / 语音 / 物理都在那边';
    bOpen.addEventListener('click', function () {
      if (!api.bodyOpenSettings) { toast('主进程 / preload 还是旧的，重启一次工作台', true); return; }
      bOpen.disabled = true;
      Promise.resolve(api.bodyOpenSettings()).then(function (r) {
        bOpen.disabled = false;
        if (!r || r.ok === false) toast('打不开设置页：' + ((r && r.error) || '未知原因'), true);
      }).catch(function (e) { bOpen.disabled = false; toast('打不开设置页：' + String((e && e.message) || e), true); });
    });
    var bRestart = mk('button', 'psed-add', '重启身体');
    bRestart.type = 'button';
    bRestart.title = '按当前设置重拉 dsh-pet；保存形象后也会自动重启一次';
    bRestart.addEventListener('click', function () {
      if (!api.bodyRestart) { toast('主进程 / preload 还是旧的，重启一次工作台', true); return; }
      bRestart.disabled = true;
      Promise.resolve(api.bodyRestart()).then(function (r) {
        bRestart.disabled = false;
        if (!r || r.ok === false) toast('重启失败：' + ((r && r.error) || '未知原因'), true);
        else toast('已重启身体');
      }).catch(function (e) { bRestart.disabled = false; toast('重启失败：' + String((e && e.message) || e), true); });
    });
    var bRefresh = mk('button', 'psed-add', '刷新');
    bRefresh.type = 'button';
    bRefresh.addEventListener('click', function () { closeDlg(); window.openPetAppearance(); });
    hostBtns.appendChild(bOpen);
    hostBtns.appendChild(bRestart);
    hostBtns.appendChild(bRefresh);
    host.appendChild(hostBtns);

    // 4. 多宠清单：所有宠物都列出来，不只当前一只
    var petsSec = section('多宠清单（只读）',
      'dsh-pet 原生的多宠全部列出；工作台只把 body.pet 指向的那只当自己的皮肤，其它宠物仍由 dsh-pet 管理。');
    if (!d.pets || !d.pets.length) {
      petsSec.appendChild(mk('div', 'psed-note', '配置里没有宠物。'));
    } else {
      d.pets.forEach(function (p) {
        var box = mk('div', 'pa-pet' + (p.isActive ? ' is-active' : ''));
        var top = mk('div', 'pa-pet-top');
        top.appendChild(mk('span', 'pa-pet-name', p.name + '（' + p.id + '）'));
        top.appendChild(mk('span', 'pa-pet-tag', p.isActive ? '工作台皮肤' : (p.display === 'none' ? '不显示' : displayText(p.display))));
        box.appendChild(top);
        box.appendChild(mk('div', 'pa-pet-meta',
          '尺寸 ' + p.size + 'px' +
          (p.sizePercent != null ? ' / 网页 ' + p.sizePercent + '%' : ' / 网页默认') +
          ' · ' + (p.position.corner || '?') + ' (' + p.position.marginX + ',' + p.position.marginY + ')' +
          ' · 固定 ' + (p.fixedEnabled ? '开' : '关') +
          ' · 余额 ' + (p.balanceEnabled ? '开' : '关') +
          ' · 碎碎念 ' + (p.whisperEnabled ? '开' : '关') +
          ' · 工作状态 ' + (p.workStatusEnabled ? '开' : '关') +
          ' · 人设 ' + (p.hasCustomPrompt ? (p.promptChars + ' 字') : '默认')));
        petsSec.appendChild(box);
      });
    }

    // 5. 全局外观 / 物理：能改的放控件，其它全部摊开
    var globalSec = section('全局外观 / 物理',
      '这些字段是 dsh-pet 的全局外观参数；可改的做成控件，整段物理 / 动画权重只读展示。');
    var click = addCheck(globalSec, '点击音效（clickSoundEnabled）', globals.clickSoundEnabled !== false, '');
    var confine = addCheck(globalSec, '限制在当前屏幕（confineToScreen：抛掷 / 漫游不跨屏）', !!globals.confineToScreen, '');
    var fontRow = mk('div', 'pa-grid3');
    var famWrap = mk('div', 'psed-field');
    famWrap.appendChild(mk('div', 'psed-fl', '字体（font.family）'));
    var fam = document.createElement('select');
    fam.className = 'psed-input';
    [['candy', '软糖体 candy'], ['yahei', '微软雅黑 yahei'], ['youyuan', '幼圆 youyuan'], ['kaiti', '楷体 kaiti'], ['simsun', '宋体 simsun'], ['comic', 'Comic comic'], ['system', '系统 system']].forEach(function (x) {
      var op = document.createElement('option');
      op.value = x[0]; op.textContent = x[1];
      if (font.family === x[0]) op.selected = true;
      fam.appendChild(op);
    });
    famWrap.appendChild(fam);
    fontRow.appendChild(famWrap);
    var fsWrap = mk('div', 'psed-field');
    fsWrap.appendChild(mk('div', 'psed-fl', '字号（4–200）'));
    var fs = document.createElement('input');
    fs.className = 'psed-input'; fs.type = 'number'; fs.min = '4'; fs.max = '200';
    fs.value = String(Number(font.size) || 21);
    fsWrap.appendChild(fs);
    fontRow.appendChild(fsWrap);
    var followWrap = mk('div', 'pa-checkwrap');
    var follow = addCheck(followWrap, '字号随宠物大小缩放（followPet）', font.followPet !== false, '');
    fontRow.appendChild(followWrap);
    globalSec.appendChild(fontRow);

    var kvbox = mk('div', 'pa-kvbox');
    kv(kvbox, '通知（notificationsEnabled）', globals.notificationsEnabled ? '开' : '关');
    kv(kvbox, '聚焦时也提醒（notifyWhenFocused）', globals.notifyWhenFocused ? '开' : '关');
    kv(kvbox, '碎碎念配图（whisperImageEnabled）', globals.whisperImageEnabled ? '开' : '关');
    kv(kvbox, '对话配图（chatImageEnabled）', globals.chatImageEnabled ? '开' : '关');
    kv(kvbox, '对话动作联动（chatAnimationEnabled）', globals.chatAnimationEnabled ? '开' : '关');
    kv(kvbox, '系统托盘（trayEnabled）', globals.trayEnabled === false ? '关' : '开');
    kv(kvbox, '语音（voiceEnabled）', globals.voiceEnabled ? ('开 · ' + (globals.voiceName || '默认音色')) : '关');
    kv(kvbox, '语音细分', '碎碎念 ' + (globals.voiceWhisperEnabled ? '开' : '关') + ' / 待办 ' + (globals.voiceTodoEnabled ? '开' : '关') + ' / 通知 ' + (globals.voiceNotifyEnabled ? '开' : '关'));
    kv(kvbox, '语音音量 / 识别', (Number.isFinite(Number(globals.voiceVolume)) ? globals.voiceVolume : 1) + ' / ' + (globals.speechProvider || 'dsh'));
    kv(kvbox, '天气城市（environmentCity）', globals.environmentCity || '空（自动）');
    kv(kvbox, '对话上下文（chatMemoryRounds）', globals.chatMemoryRounds == null ? '默认' : globals.chatMemoryRounds);
    kv(kvbox, '对话配图上限（chatImageLimit）', globals.chatImageLimit == null ? '默认' : globals.chatImageLimit);
    kv(kvbox, '碎碎念模型（whisperModel）', jsonText(globals.whisperModel));
    kv(kvbox, '对话模型（chatModel）', jsonText(globals.chatModel));
    kv(kvbox, '物理（physics）', jsonText(globals.physics));
    kv(kvbox, '动画权重（animationWeights）', jsonText(globals.animationWeights));
    kv(kvbox, '事件间隔（eventsRefreshSec）', jsonText(globals.eventsRefreshSec));
    globalSec.appendChild(kvbox);

    // 6. 原始配置：完整摊开，可滚动 / 复制
    var rawSec = section('原始配置（只读）',
      'main-config.jsonc 的完整解析结果；人格 whisperPrompt 也在这里，不在别处再藏一份。');
    var rawPre = mk('pre', 'pa-raw', JSON.stringify(d.raw || {}, null, 2));
    rawSec.appendChild(rawPre);
    var rawNote = mk('div', 'psed-note',
      '文件：' + (d.file || '—') + (d.backupFile ? '\n备份：' + d.backupFile + '（保存前自动写）' : ''));
    rawSec.appendChild(rawNote);
    var rawBtns = mk('div', 'psed-row');
    var copy = mk('button', 'psed-add', '复制原始配置');
    copy.type = 'button';
    copy.addEventListener('click', function () {
      try {
        var text = JSON.stringify(d.raw || {}, null, 2);
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(function () { toast('已复制到剪贴板'); }, function () { toast('复制失败：浏览器没给剪贴板权限', true); });
        } else {
          var ta = document.createElement('textarea');
          ta.value = text; ta.style.position = 'fixed'; ta.style.left = '-9999px';
          document.body.appendChild(ta); ta.select();
          var ok = false;
          try { ok = document.execCommand('copy'); } catch (e) { wbWarn(e); }
          ta.remove();
          toast(ok ? '已复制到剪贴板' : '复制失败', !ok);
        }
      } catch (e) { toast('复制失败：' + String((e && e.message) || e), true); }
    });
    rawBtns.appendChild(copy);
    rawSec.appendChild(rawBtns);

    secs.appendChild(shape);
    secs.appendChild(host);
    secs.appendChild(petsSec);
    secs.appendChild(globalSec);
    secs.appendChild(rawSec);

    // 7. 底部：保存 / 取消
    var foot = mk('div', 'psed-foot');
    foot.appendChild(mk('div', 'psed-fh', '保存只改形象（display / size / position / fixed / 字体 / 点击音效 / 限制当前屏幕），人格与台词仍归「人格」'));
    var cancel = mk('button', 'psed-btn', '取消');
    cancel.type = 'button';
    var save = mk('button', 'psed-btn is-primary', '保存形象');
    save.type = 'button';
    if (typeof api.appearanceSet !== 'function') {
      save.disabled = true;
      save.title = '主进程 / preload 还是旧的，重启一次工作台';
    } else if (!pet) {
      save.disabled = true;
      save.title = '没找到 body.pet 指向的宠物，先修配置';
    }
    foot.appendChild(cancel);
    foot.appendChild(save);
    dlg.appendChild(foot);

    function closeDlg() {
      try { document.removeEventListener('keydown', onKey); } catch (e) { wbWarn(e); }
      try { mask.remove(); } catch (e) { wbWarn(e); }
    }
    function onKey(e) { if (e && e.key === 'Escape') closeDlg(); }
    close.addEventListener('click', closeDlg);
    cancel.addEventListener('click', closeDlg);
    mask.addEventListener('click', function (e) { if (e.target === mask) closeDlg(); });
    document.addEventListener('keydown', onKey);

    save.addEventListener('click', function () {
      var payload = {
        display: disp.value,
        size: Number(size.value),
        sizePercent: pct.value.trim() === '' ? null : Number(pct.value),
        position: { corner: corner.value, marginX: Number(mx.value), marginY: Number(my.value) },
        fixedEnabled: !!fixed.checked,
        clickSoundEnabled: !!click.checked,
        confineToScreen: !!confine.checked,
        font: { family: fam.value, size: Number(fs.value), followPet: !!follow.checked }
      };
      save.disabled = true;
      Promise.resolve(api.appearanceSet(payload)).then(function (r) {
        save.disabled = false;
        r = r || {};
        if (r.ok === false) { toast('保存失败：' + (r.error || '未知原因'), true); return; }
        toast(r.changed ? ('形象已保存' + (r.restarted ? '，身体已重启' : '')) : '形象没有变化');
        closeDlg();
      }).catch(function (e) { save.disabled = false; toast('保存失败：' + String((e && e.message) || e), true); });
    });

    mask.appendChild(dlg);
    document.body.appendChild(mask);
    return null;
  });
};
