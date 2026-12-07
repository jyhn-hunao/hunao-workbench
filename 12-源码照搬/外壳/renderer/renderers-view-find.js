// renderers-view-find.js —— view 面板的文件内查找（2026-12-07 从 renderers-view.js 拆出）
//
// 查找子系统只跟「当前编辑器 / 查找条 / 预览状态」打交道，搬出来做成工厂：
// 主渲染器把 cm / taEl / disposed / cur / B / el / wbWarn / editorText 以 getter 传进来，
// 函数体一行未改（只把闭包变量换成 ctx.*），这样 hot reload 也不会重复声明。

/* global getComputedStyle */

function createViewFind(ctx) {
  var find = {
    open: false, query: '', caseSensitive: false, matches: [], index: -1, truncated: false,
    dirty: false, timer: 0, bar: null, input: null, countEl: null, prev: null, next: null,
    caseBtn: null, closeBtn: null, marks: [], curMark: null
  };
  var FIND_MAX = 2000;
  var FIND_MARK_MAX = 1000;   // 实际画高亮的匹配数上限：大文件 + 超长列表时别一次 markText 上千个

  // ---- 文件内查找（Ctrl+F，2026-11-24 起改走 CodeMirror）----
  // 作用域只有当前编辑器。匹配全部高亮、当前命中单独标色；导航（Enter / ↑ / ↓）才选中命中，
  // 文档变更触发的重搜只刷新高亮与计数，绝不抢光标。⛔ 不读盘、不调用全局搜索、不改文件。
  function resetFindState() {
    if (find.timer) { clearTimeout(find.timer); find.timer = 0; }
    clearFindMarks();
    find.open = false; find.query = ''; find.matches = []; find.index = -1; find.truncated = false; find.dirty = false;
    find.bar = null; find.input = null; find.countEl = null; find.prev = null; find.next = null;
    find.caseBtn = null; find.closeBtn = null;
    if (ctx.B && ctx.B.find) ctx.B.find.classList.remove('is-active');
  }
  function escapeFindRe(s) {
    return String(s == null ? '' : s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  function clearFindMarks() {
    if (find.curMark) { try { find.curMark.clear(); } catch (e) { ctx.wbWarn(e) } find.curMark = null; }
    (find.marks || []).forEach(function (m) { try { m.clear(); } catch (e) { ctx.wbWarn(e) } });
    find.marks = [];
  }
  function applyFindMarks() {
    clearFindMarks();
    if (!ctx.cm || !find.open || find.dirty || !find.matches.length) return;
    const limit = Math.min(find.matches.length, FIND_MARK_MAX);
    for (let i = 0; i < limit; i++) {
      if (i === find.index) continue;   // 当前命中单独标
      const m = find.matches[i];
      find.marks.push(ctx.cm.markText(ctx.cm.posFromIndex(m.start), ctx.cm.posFromIndex(m.end), { className: 'view-find-hit' }));
    }
    updateFindActive();
  }
  function updateFindActive() {
    if (find.curMark) { try { find.curMark.clear(); } catch (e) { ctx.wbWarn(e) } find.curMark = null; }
    if (!ctx.cm || find.index < 0 || find.index >= find.matches.length) return;
    const m = find.matches[find.index];
    find.curMark = ctx.cm.markText(ctx.cm.posFromIndex(m.start), ctx.cm.posFromIndex(m.end), { className: 'view-find-hit view-find-cur' });
  }
  function updateFindCount() {
    if (!find.countEl) return;
    const q = String(find.input ? find.input.value : find.query || '');
    find.query = q;
    const has = find.matches.length > 0;
    if (!q) find.countEl.textContent = '';
    else if (find.dirty) find.countEl.textContent = '…';
    else if (!has) find.countEl.textContent = '无结果';
    else find.countEl.textContent = (find.index + 1) + '/' + find.matches.length + (find.truncated ? '+' : '');
    find.countEl.classList.toggle('is-bad', !!q && !find.dirty && !has);
    if (find.prev) find.prev.disabled = !has;
    if (find.next) find.next.disabled = !has;
  }
  function lineNumberAt(text, offset) {
    let line = 1;
    const stop = Math.max(0, Math.min(offset, text.length));
    for (let i = 0; i < stop; i++) if (text.charCodeAt(i) === 10) line++;
    return line;
  }
  function scrollToFindMatch(selectMatch) {
    if (!find.matches.length || find.index < 0) return;
    const m = find.matches[find.index];
    // 文档变更触发的重搜（selectMatch=false）只刷新高亮，绝不抢光标 / 选字，
    // 否则用户点别处接着打字时，命中词会被重新选中、把输入顶成替换（2026-11-25 修复）。
    if (selectMatch === false) { updateFindActive(); return; }
    if (ctx.cm) {
      const from = ctx.cm.posFromIndex(m.start);
      const to = ctx.cm.posFromIndex(m.end);
      try { ctx.cm.focus(); } catch (e) { ctx.wbWarn(e) }
      ctx.cm.setSelection(from, to);
      ctx.cm.scrollIntoView({ from: from, to: to }, 80);
    } else if (ctx.taEl) {
      const text = ctx.editorText();
      const line = lineNumberAt(text, m.start);
      const lineStart = text.lastIndexOf('\n', Math.max(0, m.start - 1)) + 1;
      const col = Math.max(0, m.start - lineStart);
      try { ctx.taEl.focus(); ctx.taEl.setSelectionRange(m.start, m.end); } catch (e) { ctx.wbWarn(e) }
      const lh = parseFloat(getComputedStyle(ctx.taEl).lineHeight) || 24;
      const cw = (parseFloat(getComputedStyle(ctx.taEl).fontSize) || 14) * 0.6;
      ctx.taEl.scrollTop = Math.max(0, (line - 1) * lh - ctx.taEl.clientHeight / 3);
      ctx.taEl.scrollLeft = Math.max(0, col * cw - ctx.taEl.clientWidth / 3);
    }
    updateFindActive();
  }
  function runFind(keepIndex, selectMatch) {
    if (!ctx.taEl) return;
    const prev = find.index;
    const q = String(find.input ? find.input.value : '');
    find.query = q;
    find.dirty = false;
    find.matches = [];
    find.index = -1;
    find.truncated = false;
    clearFindMarks();
    if (q) {
      const text = ctx.editorText();
      let re = null;
      try { re = new RegExp(escapeFindRe(q), find.caseSensitive ? 'g' : 'gi'); } catch (e) { re = null; }
      if (re) {
        let m;
        while ((m = re.exec(text)) !== null) {
          if (!m[0]) { re.lastIndex++; continue; }
          find.matches.push({ start: m.index, end: m.index + m[0].length });
          if (find.matches.length >= FIND_MAX) { find.truncated = true; break; }
        }
      }
      if (find.matches.length) {
        let idx = 0;
        if (keepIndex && prev >= 0) idx = Math.min(prev, find.matches.length - 1);
        else {
          const base = ctx.cm ? ctx.cm.indexFromPos(ctx.cm.getCursor('from')) : (ctx.cur.mode === 'edit' ? Number(ctx.taEl.selectionStart) || 0 : 0);
          let at = -1;
          for (let i = 0; i < find.matches.length; i++) {
            if (find.matches[i].start >= base) { at = i; break; }
          }
          idx = at >= 0 ? at : 0;
        }
        find.index = idx;
      }
    }
    applyFindMarks();
    updateFindCount();
    if (find.matches.length) scrollToFindMatch(selectMatch);
  }
  function scheduleFind(keepIndex, selectMatch) {
    if (find.timer) { clearTimeout(find.timer); find.timer = 0; }
    find.timer = setTimeout(function () {
      find.timer = 0;
      if (!find.open || ctx.disposed) return;
      runFind(keepIndex, selectMatch);
    }, 180);
  }
  function noteFindTextChanged() {
    if (!find.open) return;
    find.dirty = true;
    find.matches = [];
    find.index = -1;
    clearFindMarks();
    updateFindCount();
    scheduleFind(false, false);   // 文档被改动了：只重算高亮与计数，不抢光标 / 不跳滚动
  }
  function openFind() {
    if (!find.bar || !find.input) return;
    find.open = true;
    find.bar.classList.remove('is-hidden');
    if (ctx.B.find) ctx.B.find.classList.add('is-active');
    try { find.input.focus(); find.input.select(); } catch (e) { ctx.wbWarn(e) }
    if (find.input.value) {
      if (!find.matches.length) { find.dirty = true; updateFindCount(); }
      scheduleFind(true);
    } else updateFindCount();
  }
  function closeFind() {
    if (!find.open) return;
    find.open = false;
    if (find.timer) { clearTimeout(find.timer); find.timer = 0; }
    find.matches = []; find.index = -1; find.truncated = false; find.dirty = false;
    clearFindMarks();
    updateFindCount();
    if (find.bar) find.bar.classList.add('is-hidden');
    if (ctx.B.find) ctx.B.find.classList.remove('is-active');
    if (ctx.cm) { try { ctx.cm.focus(); } catch (e) { ctx.wbWarn(e) } }
    else if (ctx.taEl) { try { ctx.taEl.focus({ preventScroll: true }); } catch (e) { ctx.wbWarn(e) } }
  }
  function ensureFindResults(keepIndex) {
    if (!find.input) return;
    if (find.timer || find.query !== find.input.value) {
      if (find.timer) { clearTimeout(find.timer); find.timer = 0; }
      runFind(!!keepIndex);
    }
  }
  function moveFind(delta) {
    const hadMatches = find.matches.length;
    ensureFindResults(false);
    if (!find.matches.length) return;
    if (!hadMatches) {
      // 刚搜完（输入后立刻按 Enter）：先停在第一个 / 最后一个，不要再多跳一格
      if (delta < 0) find.index = find.matches.length - 1;
      updateFindCount();
      scrollToFindMatch();
      return;
    }
    find.index = (find.index + delta + find.matches.length) % find.matches.length;
    updateFindCount();
    scrollToFindMatch();
  }
  function buildFindBar(wrap) {
    const bar = ctx.el('div', 'view-find is-hidden');
    const input = ctx.el('input', 'view-find-input');
    input.type = 'text';
    input.placeholder = '在文件内查找…';
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', '在文件内查找');
    const count = ctx.el('span', 'view-find-count', '');
    const mk = function (label, title) {
      const b = ctx.el('button', 'view-find-btn', label);
      b.type = 'button'; b.title = title; return b;
    };
    const prev = mk('↑', '上一个（Shift+Enter）');
    const next = mk('↓', '下一个（Enter）');
    const caseBtn = mk('Aa', '区分大小写');
    const close = mk('✕', '关闭查找（Esc）');
    bar.appendChild(input); bar.appendChild(count); bar.appendChild(prev); bar.appendChild(next);
    bar.appendChild(caseBtn); bar.appendChild(close);
    find.bar = bar; find.input = input; find.countEl = count;
    find.prev = prev; find.next = next; find.caseBtn = caseBtn; find.closeBtn = close;
    input.addEventListener('input', function () {
      find.query = input.value;
      find.dirty = false;
      if (!find.query) {
        if (find.timer) { clearTimeout(find.timer); find.timer = 0; }
        find.matches = []; find.index = -1; find.truncated = false;
        clearFindMarks(); updateFindCount();
      } else {
        find.dirty = true;
        find.matches = []; find.index = -1; find.truncated = false;
        clearFindMarks();
        updateFindCount();
        scheduleFind(false);
      }
    });
    input.addEventListener('keydown', function (ev) {
      ev.stopPropagation();
      if (ev.key === 'Escape') { ev.preventDefault(); closeFind(); return; }
      if (ev.key === 'Enter') { ev.preventDefault(); moveFind(ev.shiftKey ? -1 : 1); }
    });
    [prev, next, caseBtn].forEach(function (b) {
      b.addEventListener('mousedown', function (ev) { ev.preventDefault(); });  // 点按钮不把焦点从输入框抢走
    });
    prev.addEventListener('click', function () { moveFind(-1); });
    next.addEventListener('click', function () { moveFind(1); });
    caseBtn.addEventListener('click', function () {
      find.caseSensitive = !find.caseSensitive;
      caseBtn.classList.toggle('is-on', find.caseSensitive);
      caseBtn.title = find.caseSensitive ? '区分大小写：开（点击切换）' : '区分大小写：关（点击切换）';
      if (find.input && find.input.value) scheduleFind(true);
    });
    close.addEventListener('click', function () { closeFind(); });
    bar.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') { ev.preventDefault(); closeFind(); }
    });
    wrap.appendChild(bar);
    find.caseSensitive = false;
    caseBtn.classList.remove('is-on');
    updateFindCount();
  }
  function onFindKey(ev) {
    if (ctx.disposed) return;
    if (ev.key === 'Escape' && find.open) { ev.preventDefault(); ev.stopPropagation(); closeFind(); return; }
    if (!(ev.ctrlKey || ev.metaKey) || ev.altKey || ev.shiftKey) return;  // Ctrl+Shift+F 留给全局搜索
    if (String(ev.key || '').toLowerCase() !== 'f') return;
    if (ctx.cur.kind !== 'text' || !ctx.taEl) return;
    ev.preventDefault();
    ev.stopPropagation();
    openFind();
  }

  return {
    find: find,
    resetFindState: resetFindState,
    buildFindBar: buildFindBar,
    onFindKey: onFindKey,
    openFind: openFind,
    closeFind: closeFind,
    noteFindTextChanged: noteFindTextChanged,
    scheduleFind: scheduleFind,
    moveFind: moveFind,
    runFind: runFind,
    updateFindCount: updateFindCount,
    clearFindMarks: clearFindMarks,
    ensureFindResults: ensureFindResults
  };
}
