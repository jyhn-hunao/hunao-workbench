// 渲染分区 · neuron 调色（从 renderers-neuron.js 拆出 · 2026-12-07）
// 只把皮肤令牌读成画布颜色；GROUP_TOKEN 仍由主文件提供。
// 顶层只声明 function（⟳ 热重载会重复执行本文件，const/let 会重复声明报错）。
function createNeuronPalette(ctx) {
  const GROUP_TOKEN = ctx.GROUP_TOKEN

  function cssVar(name, fallback) {
    try {
      const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
      return v || fallback;
    } catch (e) { return fallback; }
  }
  function cssRgb(name, fallback) {
    const v = cssVar(name, '');
    if (!v) return fallback;
    if (v.charAt(0) === '#') {
      let s = v.slice(1);
      if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
      return parseInt(s.slice(0, 2), 16) + ',' + parseInt(s.slice(2, 4), 16) + ',' + parseInt(s.slice(4, 6), 16);
    }
    const m = v.match(/rgba?\(([^)]+)\)/);
    if (m) {
      const p = m[1].split(',').map(function (x) { return parseFloat(x); });
      return p[0] + ',' + p[1] + ',' + p[2];
    }
    return fallback;
  }
  function isLightTheme() {
    try { return document.documentElement.dataset.theme === 'light'; } catch (e) { return false; }
  }
  function kcolor(group) {
    return cssVar(GROUP_TOKEN[group] || '--text-dim', isLightTheme() ? '#6e6960' : '#918b80');
  }
  function kpal() {
    const light = isLightTheme();
    const text = cssRgb('--text', light ? '52,49,43' : '211,205,194');
    const dim = cssRgb('--text-dim', light ? '110,105,96' : '145,139,128');
    const accent = cssRgb('--accent', light ? '76,107,138' : '134,162,192');
    const site = cssRgb('--site-accent', accent);
    const warn = cssRgb('--warn', light ? '148,98,42' : '201,162,100');
    const card = cssRgb('--bg-card', light ? '252,249,243' : '34,33,30');
    const canvas = cssRgb('--bg', light ? '233,230,223' : '23,22,20');
    // 标签描边：--line 存的是 "r,g,b" 三元组（不是 hex），直接读原样，给标签卡片一圈细线，
    // 免得「近白卡片贴在近白背景上」看不出边界（2026-12-03 用户：字看不清）
    const line = cssVar('--line', light ? '32,52,40' : '255,255,255');
    if (light) {
      return {
        paper: true,
        starRGB: text, starK: 0.045,
        edge: { memory: dim, project: site, dep: accent, other: dim },
        edgeBaseA: 0.28, edgeGlowK: 0.10,
        growA: accent, growB: accent,
        scanA: accent, scanB: accent,
        flashA: accent, flashB: accent, flashC: accent, flashK: 0.30,
        waveA: accent, waveK: 0.30,
        sweep0: 'rgba(' + accent + ',0)', sweep1: 'rgba(' + accent + ',.035)', sweep2: 'rgba(' + accent + ',.10)',
        sweepLine: accent, sweepLineK: 0.18,
        partA: accent,
        glowK1: 0.20, glowK2: 0.06, glowR: 2.6,
        nodeHi: 0.40, nodeEdgeA: 0.85, glossA: 0.35,
        ringNew: 'rgba(' + text + ',.16)', ringCore: accent, ringRot: accent, ringSel: text,
        labelBg: card, labelBgA: 0.95, labelBgForceA: 1,
        // ⚠ 必须是完整颜色字符串：cssRgb 返回的是裸 "36,49,42"，直接喂 fillStyle 是非法值，
        //   浏览器会静默保留上一次的白色 ⇒ 白字白卡（2026-12-03 用户「字看不清」的真因）
        labelFg: 'rgb(' + text + ')', labelFgForce: 'rgb(' + text + ')', labelDim: 'rgba(' + dim + ',.92)',
        labelLine: line,
        delivery: warn, archived: dim
      };
    }
    return {
      paper: false,
      starRGB: text, starK: 0.07,
      edge: { memory: text, project: site, dep: accent, other: dim },
      edgeBaseA: 0.22, edgeGlowK: 0.17,
      growA: text, growB: accent,
      scanA: text, scanB: card,
      flashA: text, flashB: accent, flashC: accent, flashK: 1,
      waveA: accent, waveK: 0.34,
      sweep0: 'rgba(' + accent + ',0)', sweep1: 'rgba(' + accent + ',.055)', sweep2: 'rgba(' + text + ',.16)',
      sweepLine: text, sweepLineK: 0.22,
      partA: text,
      glowK1: 0.55, glowK2: 0.16, glowR: 3.4,
      nodeHi: 0.55, nodeEdgeA: 0.22, glossA: 0.28,
      ringNew: text, ringCore: accent, ringRot: accent, ringSel: text,
      labelBg: canvas, labelBgA: 0.55, labelBgForceA: 0.85,
      labelFg: 'rgba(' + text + ',1)', labelFgForce: 'rgb(' + text + ')', labelDim: 'rgba(' + dim + ',.8)',
      labelLine: line,
      delivery: warn, archived: dim
    };
  }

  return {
    cssVar: cssVar,
    cssRgb: cssRgb,
    isLightTheme: isLightTheme,
    kcolor: kcolor,
    kpal: kpal
  }
}
