'use strict';
// 设置弹窗骨架（2026-12-01）：outbound-settings / wechat-settings 两个弹窗的分节与行构造逐字相同，
// 抽成工厂；两个文件各把自己的闭包上下文传进来。
//
// 为什么只抽这三个：addSec / row / switchRow 是两边一模一样的结构（wxs-sec / wxs-row / wxs-switch），
// 改一次样式类名要改两处必漂移。selectRow / numberInput / numberRow 两边差异明显（类名、校验、回调），
// 留在各自文件里更清楚。
//
// 用法（在 build() 里）：
//   var kit = window.makeSettingsKit({ mk: mk, body: body, secs: secs, onDirty: function () { footError = ''; refreshDirty(); } });
//   var addSec = kit.addSec, row = kit.row, switchRow = kit.switchRow;
window.makeSettingsKit = function (ctx) {
  var mk = ctx.mk, body = ctx.body, secs = ctx.secs;

  // 1. 一张设置卡：标题 + 可选说明，挂进 body 并登记 key
  function addSec(key, titleText, hintText) {
    var card = mk('div', 'wxs-sec');
    card.appendChild(mk('div', 'wxs-sec-title', titleText));
    if (hintText) card.appendChild(mk('div', 'wxs-sec-hint', hintText));
    body.appendChild(card);
    secs[key] = card;
    return card;
  }

  // 2. 一行设置：左侧标签 + 副说明，右侧控件
  function row(label, hint, control) {
    var r = mk('div', 'wxs-row');
    var l = mk('div', 'wxs-lab-wrap');
    l.appendChild(mk('div', 'wxs-lab', label));
    if (hint) l.appendChild(mk('div', 'wxs-hint', hint));
    r.appendChild(l);
    if (control) {
      var c = mk('div', 'wxs-ctrl');
      c.appendChild(control);
      r.appendChild(c);
    }
    return r;
  }

  // 3. 开关行：勾选即写值；任何改动都清掉底部错误并重算脏状态
  function switchRow(label, hint, getVal, setVal, after) {
    var input = mk('input');
    input.type = 'checkbox';
    input.checked = !!getVal();
    var sw = mk('label', 'wxs-switch');
    var slider = mk('span', 'wxs-slider');
    sw.appendChild(input); sw.appendChild(slider);
    input.addEventListener('change', function () {
      setVal(input.checked);
      if (after) after();
      ctx.onDirty();
    });
    return { row: row(label, hint, sw), input: input };
  }

  return { addSec: addSec, row: row, switchRow: switchRow };
};
