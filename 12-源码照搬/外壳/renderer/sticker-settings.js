'use strict';
// 表情包设置弹窗（2026-12-02）：图库 + 千问生图是公共层（外壳\sticker-service.js：
//   外壳 data\stickers\<分类> + dsh-pet 内置池），不属于微信通道 —— 若挂在「鲸鲸设置」里，
//   会让下一个接进来的通道以为只对微信生效。数据面：wechat:sticker-status（公共图库概览）/
//   wechat:settings-get（千问配置）/ wechat:settings-save（只提交 stickerGen，不动微信任何开关）。
//   发送只有微信私聊这一个手动出口；QQ 群的图由 QQ 能力自己带，不走这里。

(function () {
  var api = window.app && window.app.wechat;

  function toast(msg, bad, ms) {
    try {
      if (typeof window.__tbsToast === 'function') { window.__tbsToast(msg, !!bad, ms || (bad ? 8000 : 3000)); return; }
    } catch (e) { console.warn('[sticker-settings] 顶栏通知不可用', e); }
    try { console.log('[sticker-settings] ' + msg); } catch (e2) { console.warn('[sticker-settings] 日志不可用', e2); }
  }
  function mk(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }
  function num(v, dflt, lo, hi) {
    var n = Number(v);
    return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : dflt;
  }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function diffKeys(a, b) {
    return Object.keys(b).filter(function (k) { return JSON.stringify(a[k]) !== JSON.stringify(b[k]); });
  }

  // 1. 建弹窗：图库卡 + 千问卡 + 微信出口卡；保存只写 stickerGen
  function build(data, st) {
    var DEF_CAT = '工作台', DEF_MODEL = 'qwen-image';
    var sg = (data.config && data.config.stickerGen) || {};
    var form = {
      apiKey: '', apiKeyConfigured: !!sg.apiKeyConfigured,
      model: String(sg.model || DEF_MODEL), baseUrl: String(sg.baseUrl || ''),
      category: String(sg.category || DEF_CAT), chat: String(sg.chat || ''),
      auto: sg.auto !== false, autoMax: num(sg.autoMax, 8, 1, 30)
    };
    var baseForm = clone(form);
    var saving = false, closed = false, footError = '';

    var mask = mk('div', 'wxs-mask');
    mask.setAttribute('role', 'presentation');
    var dlg = mk('div', 'wxs-dlg');
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-modal', 'true');
    dlg.setAttribute('aria-labelledby', 'stk-title');
    mask.appendChild(dlg);

    var head = mk('div', 'wxs-head');
    var hw = mk('div', 'wxs-hw');
    var title = mk('div', 'wxs-title', '表情包（公共）');
    title.id = 'stk-title';
    hw.appendChild(title);
    hw.appendChild(mk('div', 'wxs-sub', '所有通道共用 · 图库 / 千问生图 / 微信发送出口'));
    var closeBtn = mk('button', 'wxs-x', '✕');
    closeBtn.type = 'button';
    closeBtn.title = '关闭（未保存的修改会先确认）';
    head.appendChild(hw);
    head.appendChild(closeBtn);
    dlg.appendChild(head);

    var sum = mk('div', 'wxs-sum');
    dlg.appendChild(sum);
    function renderSummary() {
      sum.innerHTML = '';
      sum.appendChild(mk('span', 'wxs-pill ' + (st && Number(st.total) ? 'is-ok' : 'is-warn'),
        st ? ('图库 ' + (Number(st.total) || 0) + ' 张') : '图库概况未读到'));
      sum.appendChild(mk('span', 'wxs-pill ' + (form.apiKeyConfigured ? 'is-ok' : 'is-warn'),
        form.apiKeyConfigured ? '千问 Key 已配置' : '千问 Key 未配置'));
      sum.appendChild(mk('span', 'wxs-pill', '发送出口 · 微信私聊'));
    }

    var body = mk('div', 'wxs-body');
    dlg.appendChild(body);
    var secs = {};
    var kit = window.makeSettingsKit({
      mk: mk, body: body, secs: secs,
      onDirty: function () { footError = ''; refreshDirty(); }
    });
    var addSec = kit.addSec, row = kit.row, switchRow = kit.switchRow;

    function numberRow(label, hint, key, lo, hi, unit) {
      var input = mk('input', 'wxs-num');
      input.type = 'number'; input.min = String(lo); input.max = String(hi); input.step = '1';
      input.value = String(form[key]);
      input.addEventListener('input', function () {
        if (!Number.isFinite(Number(input.value))) return;
        form[key] = Number(input.value); footError = ''; refreshDirty();
      });
      input.addEventListener('blur', function () {
        form[key] = num(input.value, form[key], lo, hi);
        input.value = String(form[key]); footError = ''; refreshDirty();
      });
      var wrap = mk('div', 'wxs-num-wrap');
      wrap.appendChild(input);
      wrap.appendChild(mk('span', 'wxs-unit', unit));
      return { row: row(label, hint, wrap), input: input };
    }

    // ---- 图库：只读概览 + 打开目录；生成后自动刷新，不会还显示旧张数 ----
    var libSec = addSec('lib', '图库', '两个根合起来算一份：工作台生成/导入的图优先，dsh-pet 内置池补足；QQ 和微信看到的是同一套。');
    var libBody = mk('div', '');
    // 刷新按钮：pet-memes 有 30 秒扫描缓存，刚往目录里放完图必须能立刻重扫，否则会以为没放进去。
    var libBar = mk('div', 'wxs-key-wrap');
    var libFresh = mk('button', 'wxs-btn', '刷新图库');
    libFresh.type = 'button';
    libFresh.title = '重新扫一遍两个根，刚放进目录的图立刻出现在下面';
    libBar.appendChild(libFresh);
    libSec.appendChild(libBar);
    libSec.appendChild(libBody);
    function dirRow(label, dir, hint) {
      var wrap = mk('div', 'wxs-key-wrap');
      wrap.appendChild(mk('div', 'wxs-path', dir || '—'));
      var b = mk('button', 'wxs-btn', '打开');
      b.type = 'button';
      b.title = '在资源管理器里打开这个目录';
      b.addEventListener('click', function () {
        if (!api || typeof api.openPath !== 'function') { toast('打开目录接口没接上：重启一次工作台', true); return; }
        Promise.resolve(api.openPath(dir)).then(function (r) {
          if (r && r.ok === false) toast('打不开：' + (r.error || dir), true);
        }).catch(function (e) { toast('打不开：' + String((e && e.message) || e), true); });
      });
      wrap.appendChild(b);
      return row(label, hint || '', wrap);
    }
    function renderLib() {
      libBody.innerHTML = '';
      if (!st) {
        libBody.appendChild(mk('div', 'wxs-note is-bad', '图库概况没读到（旧版主进程或 preload）：重启一次工作台；生成和发送仍可用。'));
        return;
      }
      libBody.appendChild(dirRow('工作台图库', st.root, '生成和导入的图都落这里，一个子目录一个分类；往里放图就能用。'));
      libBody.appendChild(dirRow('dsh-pet 内置池', st.dirs && st.dirs[1], '随桌宠分发，带表情描述；不在这里改。'));
      var cats = Array.isArray(st.categories) ? st.categories : [];
      libBody.appendChild(mk('div', 'wxs-note', cats.length
        ? ('分类：' + cats.map(function (c) { return c.name + ' ' + (Number(c.count) || 0) + ' 张'; }).join(' · '))
        : '还没有分类：用下面的「生成一套」或把 PNG/JPG/GIF/WEBP 放进工作台图库即可。'));
    }
    function refreshLib() {
      if (!api || typeof api.stickerStatus !== 'function') return Promise.resolve(null);
      return Promise.resolve(api.stickerStatus({ fresh: true })).then(function (r) {
        if (!r || r.ok === false) return null;
        st = r;
        renderLib();
        renderSummary();
        return r;
      }).catch(function (e) { console.warn('[sticker-settings] 刷新图库失败', e); return null; });
    }
    libFresh.addEventListener('click', function () {
      libFresh.disabled = true;
      Promise.resolve(refreshLib()).then(function (r) {
        libFresh.disabled = false;
        toast(r ? '图库已重新扫描' : '刷新失败：图库概况没读到', !r);
      });
    });
    renderLib();

    // ---- 千问：Key / 模型 / 地址 / 分类 / 按需补图 ----
    var genSec = addSec('gen', '千问生图', 'Key 配一次全通道共用；不填也能只用现成图，AI 生图会自动退成挑图。');
    var keyInput = mk('input', 'wxs-in');
    keyInput.type = 'password'; keyInput.autocomplete = 'off';
    keyInput.placeholder = form.apiKeyConfigured ? '已配置；留空不改' : '未配置（千问 sk-ws Key）';
    var keyWrap = mk('div', 'wxs-key-wrap');
    keyWrap.appendChild(keyInput);
    keyWrap.appendChild(mk('span', 'wxs-key-state ' + (form.apiKeyConfigured ? 'is-ok' : 'is-warn'),
      form.apiKeyConfigured ? '已配置' : '未配置'));
    keyInput.addEventListener('input', function () { form.apiKey = String(keyInput.value || '').trim(); footError = ''; refreshDirty(); });
    genSec.appendChild(row('千问 API Key', '只用于生成表情，和聊天 Key 分开；旧 Key 不回显。', keyWrap));

    var modelSel = mk('select', 'wxs-select');
    var models = [[DEF_MODEL, 'qwen-image（推荐，角色一致）'],
      ['qwen-image-3.0-pro', 'qwen-image-3.0-pro（更精细）'], ['qwen-image-3.0', 'qwen-image-3.0']];
    if (form.model && models.every(function (x) { return x[0] !== form.model; })) models.push([form.model, form.model + '（当前配置）']);
    models.forEach(function (x) { var o = mk('option', '', x[1]); o.value = x[0]; modelSel.appendChild(o); });
    modelSel.value = form.model;
    modelSel.addEventListener('change', function () { form.model = String(modelSel.value || DEF_MODEL); footError = ''; refreshDirty(); });
    genSec.appendChild(row('生成模型', '换模型只影响之后生成的图，已入库的不变。', modelSel));

    var baseInput = mk('input', 'wxs-in');
    baseInput.type = 'text'; baseInput.value = form.baseUrl;
    baseInput.placeholder = '留空用默认（按 baseUrl 自动选 OpenAI 兼容 / 多模态同步 / DashScope 异步）';
    baseInput.addEventListener('input', function () { form.baseUrl = String(baseInput.value || '').trim(); footError = ''; refreshDirty(); });
    genSec.appendChild(row('接口地址', '你的 Key 走哪个端点就填哪个；填错时生成会直接报接口错，不会静默退回。', baseInput));

    var catInput = mk('input', 'wxs-in');
    catInput.type = 'text'; catInput.value = form.category; catInput.placeholder = DEF_CAT;
    catInput.addEventListener('input', function () { form.category = String(catInput.value || '').trim(); footError = ''; refreshDirty(); });
    genSec.appendChild(row('默认分类', '生成图进这个分类；斜杠、冒号等非法字符会被去掉。', catInput));

    var autoSw = switchRow('按需生成新表情',
      '模型想用图库没有的情绪时，按当前对话生成一张并入库；本条先按已有图回，下一轮起可用。关闭后只用固定分类。',
      function () { return form.auto; }, function (v) { form.auto = !!v; });
    genSec.appendChild(autoSw.row);
    var autoMaxRow = numberRow('每日按需生成上限', '防止意外消耗；达到上限后只发已有表情。固定四张套装不占额度。', 'autoMax', 1, 30, '张');
    genSec.appendChild(autoMaxRow.row);
    genSec.appendChild(mk('div', 'wxs-note',
      '今日已按需生成 ' + Number(sg.autoDoneToday || 0) + ' / ' + Number(form.autoMax) + ' 张' +
      (Number(sg.autoPending || 0) ? '；进行中 ' + Number(sg.autoPending) + ' 张' : '') +
      (sg.lastAuto && sg.lastAuto.ok === false ? '；上次失败：' + String(sg.lastAuto.error || '').slice(0, 60) : '') + '。'));

    // ---- 发送出口：不指定通道，按 QQ → 微信挑第一条通的（2026-12-02）----
    // 原先只有微信一条，微信没登录 / 内核没起时试发永远失败；QQ 是本机闸门直连协议端，通不通一次就知道。
    var outSec = addSec('out', '发送出口', '手动试发用：先走 QQ 私聊（直连协议端），不通再走微信（要鲸鲸内核在线）；哪条通就发哪条。');
    var chatInput = mk('input', 'wxs-in');
    chatInput.type = 'text'; chatInput.value = form.chat; chatInput.placeholder = '私聊昵称（例：静音胡闹）';
    chatInput.addEventListener('input', function () { form.chat = String(chatInput.value || '').trim(); footError = ''; refreshDirty(); });
    outSec.appendChild(row('微信发送目标', '只有走微信时才用；QQ 私聊自动发给桥接配置里的 ownerUin。', chatInput));

    var emoInput = mk('input', 'wxs-key');
    emoInput.type = 'text'; emoInput.placeholder = '例：惊讶 / 无语 / 得意';
    var emoWrap = mk('div', 'wxs-key-wrap');
    emoWrap.appendChild(emoInput);
    var emoBtn = mk('button', 'wxs-btn', '补一张');
    emoBtn.type = 'button';
    emoBtn.title = '按这个情绪生成一张，加入同名分类；不发微信消息';
    emoWrap.appendChild(emoBtn);
    outSec.appendChild(row('按情绪补一张', '手动补图库缺口；生成后自动入同名分类。', emoWrap));

    var state = mk('div', 'wxs-note', '');
    function ready(needKey, needAny) {
      if (!api || typeof api.stickerGenerate !== 'function' || (needAny && typeof api.stickerSendAny !== 'function')) {
        toast('表情包接口没接上：重启一次工作台', true); return false;
      }
      if (needKey && !form.apiKey && !form.apiKeyConfigured) {
        toast('生成表情包要先填千问 API Key；不想配也可以点「从图库挑一张并发送」', true); return false;
      }
      return true;
    }
    function setState(cls, text) { state.className = 'wxs-note' + (cls ? ' ' + cls : ''); state.textContent = text; }
    function run(sendAfter, mode) {
      if (!ready(mode === 'generate', sendAfter)) return;
      if (sendAfter && !window.confirm((mode === 'generate' ? '生成一套表情，并挑一张发出去' : '从图库挑一张发出去')
        + '（先试 QQ 私聊，不通再走微信' + (form.chat ? '「' + form.chat + '」' : '') + '）？\n这会真的产生聊天消息。')) return;
      setState('', mode === 'generate' ? '正在画四张表情…（通常几十秒）' : '正在从图库挑图…');
      Promise.resolve(api.stickerGenerate({
        // 发送只要一张：微信按分类发一张，挑多了只会显示成「挑了 4 张、只发 1 张」。
        mode: mode, model: form.model, apiKey: form.apiKey || '', baseUrl: form.baseUrl,
        category: form.category, count: sendAfter && mode === 'pool' ? 1 : 4
      })).then(function (r) {
        if (!r || r.ok === false) throw new Error((r && r.error) || '未知原因');
        setState('is-ok', (r.generated ? '已生成并入库：' : '已从图库挑好：')
          + (r.files || []).length + ' 张 → 分类「' + (r.category || form.category) + '」');
        if (r.generated) refreshLib();
        if (!sendAfter) return null;
        state.textContent += '；正在排队发送…';
        return api.stickerSendAny({
          file: (r.files || [])[0] || '',
          category: r.category || form.category,
          chat: form.chat
        });
      }).then(function (s) {
        if (!s) return;
        var who = s.channel === 'qq' ? 'QQ 私聊' : (s.channel === 'wechat' ? '微信「' + (s.chat || form.chat) + '」' : '');
        if (s.ok === true) {
          var warn = s.detail && s.detail.mediaError ? '（图没发出去：' + s.detail.mediaError + '）' : '';
          setState(warn ? 'is-bad' : 'is-ok', '已从' + who + '发出：' + ((s.detail && s.detail.status) || '已确认') + warn);
          toast('表情已从' + who + '发出' + warn, !!warn);
        } else {
          var why = (s.tried || []).map(function (t) {
            return (t.channel === 'qq' ? 'QQ' : t.channel === 'wechat' ? '微信' : t.channel) + '：' + (t.status || t.error || '失败');
          }).join('；');
          setState('is-bad', '哪条都没发出去 —— ' + (why || (s && s.error) || '未知原因'));
          toast(state.textContent, true, 10000);
        }
      }).catch(function (e) {
        setState('is-bad', '表情操作失败：' + String((e && e.message) || e));
        toast(state.textContent, true, 10000);
      });
    }
    emoBtn.addEventListener('click', function () {
      var emo = String(emoInput.value || '').trim();
      if (!emo) { toast('先填一个情绪名，例：惊讶', true); return; }
      if (!ready(true, false)) return;
      emoBtn.disabled = true; emoBtn.textContent = '生成中…';
      setState('', '正在按「' + emo + '」生成一张…');
      Promise.resolve(api.stickerGenerate({ emotion: emo, category: emo, model: form.model, apiKey: form.apiKey || '', baseUrl: form.baseUrl, count: 1 }))
        .then(function (r) {
          if (!r || r.ok === false) throw new Error((r && r.error) || '未知原因');
          setState('is-ok', '已生成并入库：分类「' + (r.category || emo) + '」');
          refreshLib();
          toast('已补一张：' + (r.category || emo));
        }).catch(function (e) {
          setState('is-bad', '生成失败：' + String((e && e.message) || e));
          toast(state.textContent, true, 10000);
        }).then(function () { emoBtn.disabled = false; emoBtn.textContent = '补一张'; });
    });

    // 这个弹窗没有页签：三张卡平铺。wxs-sec 默认 display:none，必须自己点亮，
    // 否则弹窗只剩标题和底部按钮（wechat-settings 是靠页签切 is-on 的，这里没有页签）。
    ['lib', 'gen', 'out'].forEach(function (k) { if (secs[k]) secs[k].classList.add('is-on'); });

    var bar = mk('div', 'wxs-action-bar');
    function barBtn(label, fn) {
      var b = mk('button', 'wxs-btn', label);
      b.type = 'button';
      b.addEventListener('click', fn);
      bar.appendChild(b);
    }
    barBtn('生成一套（4 张）', function () { run(false, 'generate'); });
    barBtn('生成并发送一张', function () { run(true, 'generate'); });
    barBtn('从图库挑一张并发送', function () { run(true, 'pool'); });
    outSec.appendChild(bar);
    outSec.appendChild(state);
    outSec.appendChild(mk('div', 'wxs-note', '生成走千问生图（按 baseUrl 自动选协议）；不填 Key 也能从公共图库挑。图库和 Key 都是全通道共用；微信只能按分类发一张，同一分类有多张时由内核自己挑，选不了具体文件。'));

    // ---- 底部：保存只提交 stickerGen ----
    var foot = mk('div', 'wxs-foot');
    var footHint = mk('div', 'wxs-fh', '');
    var discard = mk('button', 'wxs-btn', '放弃修改');
    var saveBtn = mk('button', 'wxs-btn is-primary', '保存');
    discard.type = saveBtn.type = 'button';
    foot.appendChild(footHint); foot.appendChild(discard); foot.appendChild(saveBtn);
    dlg.appendChild(foot);

    function refreshDirty() {
      var n = diffKeys(form, baseForm).length;
      footHint.textContent = footError || (n ? ('有 ' + n + ' 项未保存修改') : '没有未保存修改');
      footHint.classList.toggle('is-dirty', !footError && !!n);
      footHint.classList.toggle('is-err', !!footError);
      discard.disabled = saving || n === 0;
      saveBtn.disabled = saving || n === 0;
      saveBtn.textContent = saving ? '保存中…' : '保存';
    }
    function close() {
      if (saving || closed) return;
      if (diffKeys(form, baseForm).length && !window.confirm('有未保存的修改，确定放弃并关闭？')) return;
      closed = true;
      document.removeEventListener('keydown', onKey, true);
      try { mask.remove(); } catch (e) { console.warn('[sticker-settings] 弹窗移除失败', e); }
    }
    function onKey(e) {
      if (e.key === 'Escape' || e.keyCode === 27) { e.preventDefault(); e.stopPropagation(); close(); }
    }

    saveBtn.addEventListener('click', function () {
      if (saving) return;
      if (!String(form.category || '').trim()) { footError = '默认分类不能为空'; refreshDirty(); return; }
      var payload = { stickerGen: {
        apiKey: form.apiKey || undefined, model: form.model, baseUrl: form.baseUrl,
        category: form.category, chat: form.chat, auto: !!form.auto, autoMax: num(form.autoMax, 8, 1, 30)
      } };
      saving = true; footError = ''; refreshDirty();
      Promise.resolve(api.settingsSave(payload)).then(function (r) {
        saving = false;
        if (!r || (r.ok === false && r.saved !== true)) {
          footError = '保存失败：' + ((r && r.error) || '主进程没有返回结果');
          refreshDirty(); toast(footError, true, 10000); return;
        }
        if (form.apiKey) {
          form.apiKey = '';
          form.apiKeyConfigured = true;
          keyInput.value = '';
          keyInput.placeholder = '已配置；留空不改';
          try { keyWrap.lastChild.textContent = '已配置'; keyWrap.lastChild.className = 'wxs-key-state is-ok'; } catch (e) { console.warn('[sticker-settings] 更新 Key 状态失败', e); }
        }
        baseForm = clone(form);
        renderSummary(); refreshDirty();
        toast(r.saved === false ? '没有需要保存的修改' : '表情包设置已保存（所有通道共用）');
      }).catch(function (e) {
        saving = false;
        footError = '保存失败：' + String((e && e.message) || e);
        refreshDirty(); toast(footError, true, 10000);
      });
    });
    discard.addEventListener('click', function () {
      if (saving) return;
      form = clone(baseForm);
      keyInput.value = '';
      keyInput.placeholder = form.apiKeyConfigured ? '已配置；留空不改' : '未配置（千问 sk-ws Key）';
      modelSel.value = form.model; baseInput.value = form.baseUrl; catInput.value = form.category;
      chatInput.value = form.chat; autoSw.input.checked = !!form.auto;
      autoMaxRow.input.value = String(form.autoMax);
      emoInput.value = ''; footError = ''; refreshDirty();
    });
    closeBtn.addEventListener('click', close);
    mask.addEventListener('click', function (e) { if (e.target === mask) close(); });

    renderSummary(); refreshDirty();
    document.body.appendChild(mask);
    document.addEventListener('keydown', onKey, true);
    try { closeBtn.focus(); } catch (e) { console.warn('[sticker-settings] 初始焦点失败', e); }
    return true;
  }

  // 2. 入口：读配置 + 图库概览，两个接口互不阻塞；图库读不到时降级但仍可生成
  window.openStickerSettings = function () {
    if (!api || typeof api.settingsGet !== 'function') {
      toast('表情包设置没接上：主进程/preload 还是旧的，重启一次工作台。', true);
      return Promise.resolve(false);
    }
    if (document.querySelector('.wxs-mask')) { toast('先关掉当前打开的设置弹窗', true); return Promise.resolve(false); }
    var stP = typeof api.stickerStatus === 'function'
      ? Promise.resolve(api.stickerStatus({ fresh: true })).catch(function () { return null; })
      : Promise.resolve(null);
    return Promise.all([Promise.resolve(api.settingsGet()), stP]).then(function (rs) {
      var r = rs[0];
      if (!r || r.ok === false) { toast('读不到表情包设置：' + ((r && r.error) || '未知原因'), true, 10000); return false; }
      return build(r, rs[1] && rs[1].ok !== false ? rs[1] : null);
    }).catch(function (e) {
      toast('读不到表情包设置：' + String((e && e.message) || e), true, 10000);
      return false;
    });
  };
})();
