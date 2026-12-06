/* 皮肤注册表（2026-12-03）
   ============================================================================
   这是「整套配色」的唯一真源：外壳令牌 + 引擎 --dsw-* 令牌都从这里展开。
   加一套皮肤 = 在本文件 SKINS 里加一条 core（深/浅各 20 来个色），
   其余令牌（描边 / 柔光 / 阴影 / 滚动条 / 引擎 150+ 令牌）全部由 expand() 推导，
   ⛔ 不要再去 styles-*.css 或 engine-skin.js 里各写一份颜色。

   约定：
   - state 存 localStorage['guiSkin.v1']，脚本在 <head> 里同步应用（先于首帧，防闪色）。
   - 深浅仍由顶栏外观按钮控制；本文件只负责「同一深浅下换材质」。
   - Node 可 require 本文件做完整性校验（test.mjs / 手工 node -e 都行）。 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.__wbSkins = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  var SKIN_KEY = 'guiSkin.v1';
  var THEME_KEY = 'guiTheme.v2';
  var DEFAULT_ID = 'mist';

  // ---------- 颜色工具 ----------
  function hex(v) {
    var s = String(v).replace('#', '');
    if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
    return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
  }
  function rgbStr(hexv) {
    var c = hex(hexv);
    return c[0] + ',' + c[1] + ',' + c[2];
  }
  function rgba(hexv, a) {
    var c = hex(hexv);
    return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')';
  }
  function toneRgba(tone, a) { return 'rgba(' + tone + ',' + a + ')'; }
  function mix(a, b, t) {
    var x = hex(a), y = hex(b);
    var r = Math.round(x[0] + (y[0] - x[0]) * t);
    var g = Math.round(x[1] + (y[1] - x[1]) * t);
    var bl = Math.round(x[2] + (y[2] - x[2]) * t);
    return '#' + [r, g, bl].map(function (n) {
      var s = n.toString(16);
      return s.length < 2 ? '0' + s : s;
    }).join('');
  }

  // ---------- 皮肤色板：core 是唯一手写部分 ----------
  // 每条 core 只给「材质层 + 文字 + 强调 + 语义 + 实心按钮 + 线/影的色调」，
  // 其余全部推导。快捷键：canvas 画布 / panel 面板 / card 卡内卡片 / sunken 内凹井。
  var SKINS = [
    {
      id: 'mist',
      name: '雾墨',
      desc: '纸本 · 方角细线 · 黛蓝',
      core: {
        dark: {
          canvas: '#171614', chrome: '#141311', panel: '#1e1d1a', panelHover: '#252420',
          elevated: '#232220', elevated2: '#2b2a26', sunken: '#131210', card: '#22211e', cardHover: '#282723',
          text: '#d3cdc2', textDim: '#918b80',
          accent: '#86a2c0', ok: '#7ea98b', warn: '#c9a264', err: '#cf837e', violet: '#9a8ab5',
          onSolid: '#1b1a17', btnSolid: '#d9d3c6', btnSolidFg: '#1b1a17', siteAccent: '#6fb0a6',
          line: '255,246,230', shadow: '8,6,3', glow: 'rgba(198,170,128,.035)',
          radius: { xs: 2, sm: 4, md: 6, lg: 8, xl: 10, panel: 10 }, pill: '3px', depth: 'flat'
        },
        light: {
          canvas: '#e9e6df', chrome: '#f4f1ea', panel: '#f8f5ef', panelHover: '#f1ede5',
          elevated: '#f2eee6', elevated2: '#e7e2d8', sunken: '#efece5', card: '#fcf9f3', cardHover: '#f4f0e8',
          text: '#34312b', textDim: '#6e6960',
          accent: '#4c6b8a', ok: '#46705a', warn: '#94622a', err: '#a64a48', violet: '#6a4b8a',
          onSolid: '#fbf8f1', btnSolid: '#34312b', btnSolidFg: '#f8f5ef', siteAccent: '#2f6f6a',
          line: '60,52,40', shadow: '70,58,40', glow: 'rgba(120,95,60,.03)',
          radius: { xs: 2, sm: 4, md: 6, lg: 8, xl: 10, panel: 10 }, pill: '3px', depth: 'flat'
        }
      }
    },
    {
      id: 'classic',
      name: '经典',
      desc: '极简 · 中圆角 · 亮蓝',
      core: {
        dark: {
          canvas: '#04060a', chrome: '#070a0f', panel: '#0c1017', panelHover: '#151b24',
          elevated: '#12171f', elevated2: '#1a2029', sunken: '#07090e', card: '#141a23', cardHover: '#1b222c',
          text: '#ededed', textDim: '#a1a1a1',
          accent: '#7aa2ff', ok: '#3ecf8e', warn: '#f5a524', err: '#ff6369', violet: '#a78bfa',
          onSolid: '#0a0a0a', btnSolid: '#ededed', btnSolidFg: '#0a0a0a', siteAccent: '#06e7e9',
          line: '255,255,255', shadow: '0,0,0', glow: 'rgba(122,162,255,.05)',
          radius: { xs: 3, sm: 6, md: 8, lg: 10, xl: 12, panel: 12 }, pill: '999px', depth: 'soft'
        },
        light: {
          canvas: '#e9edf2', chrome: '#ffffff', panel: '#ffffff', panelHover: '#f2f5f9',
          elevated: '#f3f6fa', elevated2: '#e9eef5', sunken: '#f1f4f8', card: '#fbfcfe', cardHover: '#f3f6fa',
          text: '#171717', textDim: '#6b6b6b',
          accent: '#0070f3', ok: '#12805c', warn: '#b45309', err: '#d1242f', violet: '#6d28d9',
          onSolid: '#ffffff', btnSolid: '#171717', btnSolidFg: '#ffffff', siteAccent: '#0e7490',
          line: '15,23,42', shadow: '16,24,40', glow: 'rgba(0,112,243,.035)',
          radius: { xs: 3, sm: 6, md: 8, lg: 10, xl: 12, panel: 12 }, pill: '999px', depth: 'soft'
        }
      }
    },
    {
      id: 'jade',
      name: '青玉',
      desc: '玉石 · 大圆角药丸 · 竹青',
      core: {
        dark: {
          canvas: '#101613', chrome: '#0d1210', panel: '#161d19', panelHover: '#1c2620',
          elevated: '#1a231e', elevated2: '#22302a', sunken: '#0b100d', card: '#1b241f', cardHover: '#212c26',
          text: '#cdd8d1', textDim: '#8b9a90',
          accent: '#7fb8a4', ok: '#86b98c', warn: '#c9a26a', err: '#c97f7b', violet: '#9d8fbf',
          onSolid: '#0f1512', btnSolid: '#cfdcd4', btnSolidFg: '#101613', siteAccent: '#5fb3a1',
          line: '230,246,238', shadow: '5,10,7', glow: 'rgba(120,180,150,.04)',
          radius: { xs: 6, sm: 10, md: 14, lg: 18, xl: 22, panel: 20 }, pill: '999px', depth: 'glow'
        },
        light: {
          canvas: '#e4eae5', chrome: '#eef3ee', panel: '#f7faf7', panelHover: '#edf2ed',
          elevated: '#eef4ef', elevated2: '#dfe8e1', sunken: '#e9efea', card: '#fbfdfb', cardHover: '#f1f6f2',
          text: '#24312a', textDim: '#5f6f64',
          accent: '#2f6b58', ok: '#2f6b4a', warn: '#8a5f24', err: '#9c4a45', violet: '#6a5590',
          onSolid: '#f7faf7', btnSolid: '#24312a', btnSolidFg: '#f7faf7', siteAccent: '#1f6f63',
          line: '32,52,40', shadow: '40,62,48', glow: 'rgba(47,107,88,.04)',
          radius: { xs: 6, sm: 10, md: 14, lg: 18, xl: 22, panel: 20 }, pill: '999px', depth: 'glow'
        }
      }
    }
  ];

  var CORE_KEYS = ['canvas', 'chrome', 'panel', 'panelHover', 'elevated', 'elevated2', 'sunken',
    'card', 'cardHover', 'text', 'textDim', 'accent', 'ok', 'warn', 'err', 'violet',
    'onSolid', 'btnSolid', 'btnSolidFg', 'siteAccent', 'line', 'shadow', 'glow', 'radius', 'pill', 'depth'];

  // ---------- 外壳令牌 ----------
  function shellVars(c, isDark) {
    var t = c.line;
    var s = c.shadow;
    var d = isDark ? 1 : 0;
    var rad = c.radius || { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, panel: 28 };
    var hi = isDark ? toneRgba(t, .035) : 'rgba(255,255,255,.75)';
    var v = {
      '--bg': c.canvas,
      '--bg-chrome': c.chrome,
      '--bg-panel': c.panel,
      '--bg-panel-hover': c.panelHover,
      '--bg-elevated': c.elevated,
      '--bg-elevated-2': c.elevated2,
      '--bg-sunken': c.sunken,
      '--bg-card': c.card,
      '--bg-card-hover': c.cardHover,
      '--border': toneRgba(t, isDark ? .09 : .12),
      '--text': c.text,
      '--text-dim': c.textDim,
      '--accent': c.accent,
      '--accent-soft': rgba(c.accent, isDark ? .13 : .09),
      '--accent-line': rgba(c.accent, isDark ? .34 : .28),
      '--ring': rgba(c.accent, isDark ? .55 : .45),
      '--ok': c.ok,
      '--ok-soft': rgba(c.ok, .10),
      '--ok-line': rgba(c.ok, isDark ? .30 : .28),
      '--warn': c.warn,
      '--warn-soft': rgba(c.warn, .10),
      '--warn-line': rgba(c.warn, isDark ? .32 : .28),
      '--err': c.err,
      '--err-soft': rgba(c.err, isDark ? .10 : .08),
      '--err-line': rgba(c.err, isDark ? .30 : .28),
      '--up': c.err,
      '--down': c.ok,
      '--up-line': rgba(c.err, isDark ? .35 : .28),
      '--down-line': rgba(c.ok, isDark ? .35 : .28),
      '--line-1': toneRgba(t, isDark ? .05 : .06),
      '--line-2': toneRgba(t, isDark ? .085 : .10),
      '--line-3': toneRgba(t, isDark ? .13 : .17),
      '--hi-line': hi,
      '--canvas-glow': c.glow,
      '--mask': toneRgba(s, isDark ? .62 : .32),
      '--viewer-bg': isDark ? mix(c.canvas, c.card, .35) : mix(c.canvas, c.panel, .5),
      '--wire': toneRgba(t, .20),
      '--scroll-thumb': toneRgba(t, isDark ? .14 : .16),
      '--scroll-thumb-hover': toneRgba(t, isDark ? .24 : .26),
      '--r-xs': rad.xs + 'px',
      '--r-sm': rad.sm + 'px',
      '--r-md': rad.md + 'px',
      '--r-lg': rad.lg + 'px',
      '--r-xl': rad.xl + 'px',
      '--r-panel': rad.panel + 'px',
      '--r-pill': c.pill || '999px',
      // 组件级：形式（形状 + 填充 + 描边 + 投影）一套令牌说了算，小部件不必各写一段
      '--btn-r': c.depth === 'glow' ? 'var(--r-pill)' : (c.depth === 'flat' ? rad.xs : rad.sm) + 'px',
      '--btn-fill': c.depth === 'flat' ? 'transparent' : c.depth === 'glow' ? 'rgba(' + rgbStr(c.accent) + ',.10)' : 'var(--bg-elevated)',
      '--btn-line': c.depth === 'glow' ? 'var(--accent-line)' : 'var(--line-2)',
      '--btn-shadow': c.depth === 'flat' ? 'none' : c.depth === 'glow' ? 'inset 0 1px 0 var(--hi-line)' : 'var(--sh-1)',
      '--tag-r': c.depth === 'flat' ? rad.xs + 'px' : c.depth === 'glow' ? 'var(--r-pill)' : rad.sm + 'px',
      '--tag-fill': c.depth === 'flat' ? 'transparent' : c.depth === 'glow' ? 'rgba(' + rgbStr(c.accent) + ',.14)' : 'var(--bg-elevated)',
      '--tag-line': c.depth === 'glow' ? 'var(--accent-line)' : 'var(--line-2)',
      '--card-r': rad.lg + 'px',
      '--card-shadow': c.depth === 'flat' ? 'none' : 'var(--sh-1)',
      '--field-r': rad.sm + 'px',
      // 悬浮提示（.wb-tip）：浮层族——圆角/密度/底/投影/左侧竖条全由 depth 决定，样式里不再写死玻璃底
      '--tip-r': c.depth === 'glow' ? rad.lg + 'px' : c.depth === 'flat' ? rad.xs + 'px' : rad.md + 'px',
      '--tip-pad': c.depth === 'glow' ? '9px 14px' : c.depth === 'flat' ? '7px 11px' : '7px 12px',
      '--tip-bg': c.depth === 'flat'
        ? c.panel
        : 'linear-gradient(180deg, ' + rgba(c.depth === 'glow' ? c.card : c.elevated2, .985) + ' 0%, ' + rgba(c.panel, .99) + ' 100%)',
      '--tip-arrow': c.depth === 'flat' ? c.panel : c.depth === 'glow' ? c.card : c.elevated2,
      '--tip-line': c.depth === 'glow' ? 'var(--accent-line)' : c.depth === 'flat' ? 'var(--line-2)' : 'var(--line-1)',
      '--tip-shadow': c.depth === 'flat'
        ? '0 0 0 1px ' + toneRgba(t, .08) + ', 0 3px 10px -6px ' + toneRgba(s, .55)
        : c.depth === 'glow' ? 'var(--sh-3)' : 'var(--sh-2)',
      '--tip-bar': c.depth === 'soft' ? 'linear-gradient(180deg, ' + c.accent + ', ' + c.violet + ')' : c.accent,
      '--sh-1': isDark
        ? '0 1px 2px ' + toneRgba(s, .45) + ', 0 10px 26px -18px ' + toneRgba(s, .80)
        : '0 1px 2px ' + toneRgba(s, .05) + ', 0 0 0 1px ' + toneRgba(s, .03),
      '--sh-2': isDark
        ? '0 2px 8px ' + toneRgba(s, .40) + ', 0 20px 48px -24px ' + toneRgba(s, .85)
        : '0 6px 18px -8px ' + toneRgba(s, .12) + ', 0 0 0 1px ' + toneRgba(s, .04),
      '--sh-3': isDark
        ? '0 28px 72px -16px ' + toneRgba(s, .85) + ', 0 0 0 1px ' + toneRgba(t, .06)
        : '0 28px 64px -16px ' + toneRgba(s, .20) + ', 0 0 0 1px ' + toneRgba(t, .06),
      '--btn-solid': c.btnSolid,
      '--btn-solid-fg': c.btnSolidFg,
      '--on-solid': c.onSolid,
      '--site-accent': c.siteAccent,
      '--site-accent-soft': rgba(c.siteAccent, .10),
      '--site-accent-line': rgba(c.siteAccent, isDark ? .30 : .28),
      '--violet': c.violet,
      // 页面底纹三段（styles-radar / styles-boot 引用，别在样式里再写死）
      '--canvas-a': c.canvas,
      '--canvas-b': isDark ? mix(c.canvas, '#ffffff', .03) : mix(c.canvas, c.panel, .45),
      '--canvas-c': isDark ? mix(c.canvas, '#000000', .10) : mix(c.canvas, c.text, .04),
      'color-scheme': isDark ? 'dark' : 'light'
    };
    // 占位：--test-tone 已在 styles-skin.css 里写 var(--ok)，这里不重复
    v['--test-tone'] = 'var(--ok)';
    return v;
  }

  // ---------- 引擎 --dsw-* 令牌 ----------
  // 160 个键与 @deepseek-ai/dsh-client-ui-theme 的语义令牌一一对应；值全部由 core 推导。
  function engineVars(c, isDark) {
    var t = c.line;
    var s = c.shadow;
    var e = {};
    var base = isDark ? c.canvas : c.panel;
    var hoverBg = isDark ? c.elevated2 : mix(c.canvas, '#000000', .82);
    var hoverLabel = isDark ? c.text : mix(c.text, '#ffffff', .55);
    var btnHover = isDark ? mix(c.btnSolid, '#ffffff', .12) : mix(c.btnSolid, '#000000', .12);
    var btnDimmed = mix(c.btnSolid, c.canvas, .62);
    var link = isDark ? mix(c.accent, '#ffffff', .25) : c.accent;
    var label1Dim = mix(c.text, c.canvas, isDark ? .07 : .06);
    var label2 = mix(c.text, c.canvas, isDark ? .32 : .20);
    var caption = mix(c.textDim, c.canvas, .20);
    var dimmed = mix(c.textDim, c.canvas, isDark ? .40 : .40);
    var b300 = mix(c.accent, '#ffffff', isDark ? .38 : .30);
    var b400 = mix(c.accent, '#ffffff', isDark ? .24 : .18);
    var b450 = mix(c.accent, '#ffffff', isDark ? .10 : .08);
    var b600 = mix(c.accent, c.canvas, isDark ? .18 : .12);
    var b800 = mix(c.accent, c.canvas, isDark ? .55 : .50);
    var b900 = mix(c.accent, c.canvas, isDark ? .65 : .60);
    var b950 = mix(c.accent, c.canvas, isDark ? .72 : .68);
    var toastBg = isDark ? c.elevated2 : c.btnSolid;
    var toastLabel = isDark ? mix(c.text, '#ffffff', .25) : c.onSolid;
    var rad = c.radius || { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, panel: 28 };

    e['--dsw-radius-xs'] = rad.xs + 'px';
    e['--dsw-radius-sm'] = rad.sm + 'px';
    e['--dsw-radius-md'] = rad.md + 'px';
    e['--dsw-radius-lg'] = rad.lg + 'px';
    e['--dsw-radius-xl'] = rad.xl + 'px';
    e['--dsw-radius-panel'] = rad.panel + 'px';

    e['--dsw-alias-bg-base'] = base;
    e['--dsw-alias-bg-layer-1'] = isDark ? c.panel : c.card;
    e['--dsw-alias-bg-layer-2'] = isDark ? c.elevated : c.elevated2;
    e['--dsw-alias-bg-layer-3'] = isDark ? c.elevated2 : mix(c.elevated2, c.text, .04);
    e['--dsw-alias-bg-overlay'] = isDark ? c.elevated2 : c.card;
    e['--dsw-alias-bg-module-platform'] = isDark ? c.panel : c.chrome;
    e['--dsw-alias-bg-multi-select'] = isDark ? c.elevated2 : c.sunken;
    e['--dsw-alias-bg-document-preview'] = isDark ? c.panel : c.sunken;
    e['--dsw-alias-label-document-preview'] = label2;
    e['--dsw-alias-bg-skeleton'] = toneRgba(t, isDark ? .07 : .06);
    e['--dsw-alias-bg-mask-1'] = toneRgba(s, isDark ? .55 : .32);
    e['--dsw-alias-bg-mask-2'] = toneRgba(s, isDark ? .32 : .18);
    e['--dsw-alias-bg-mask-3'] = toneRgba(s, isDark ? .72 : .55);
    e['--dsw-alias-bg-mask-drop'] = rgba(isDark ? c.panel : c.card, .75);

    e['--dsw-alias-border-l1'] = toneRgba(t, isDark ? .05 : .06);
    e['--dsw-alias-border-l2'] = toneRgba(t, isDark ? .085 : .10);
    e['--dsw-alias-border-l2-darkmode-thin'] = toneRgba(t, isDark ? .07 : .08);
    e['--dsw-alias-border-l3'] = toneRgba(t, isDark ? .13 : .15);
    e['--dsw-alias-border-l4'] = toneRgba(t, isDark ? .19 : .22);
    e['--dsw-alias-border-inverted'] = isDark ? 'rgba(0,0,0,.10)' : 'rgba(255,255,255,.10)';
    e['--dsw-alias-border-inverted2'] = isDark ? 'rgba(0,0,0,.14)' : 'rgba(255,255,255,.14)';
    e['--dsw-alias-border-selected'] = c.accent;

    e['--dsw-alias-label-primary'] = c.text;
    e['--dsw-alias-label-primary-bluish'] = c.text;
    e['--dsw-alias-label-primary-dimmed'] = label1Dim;
    e['--dsw-alias-label-primary-foreground'] = c.onSolid;
    e['--dsw-alias-label-primary-inverted'] = isDark ? c.elevated2 : c.elevated;
    e['--dsw-alias-label-secondary'] = label2;
    e['--dsw-alias-label-tertiary'] = c.textDim;
    e['--dsw-alias-label-caption'] = caption;
    e['--dsw-alias-label-dimmed'] = dimmed;
    e['--dsw-alias-label-on-color'] = c.onSolid;
    e['--dsw-alias-label-shimmer'] = toneRgba(t, isDark ? .28 : .18);
    e['--dsw-alias-menu-icon'] = label1Dim;
    e['--dsw-alias-link'] = link;

    e['--dsw-alias-brand-primary'] = c.btnSolid;
    e['--dsw-alias-brand-text'] = c.btnSolid;
    e['--dsw-alias-brand-primary-invert'] = c.onSolid;
    e['--dsw-alias-brand-primary-new-colorprimary-new-color'] = c.accent;
    e['--dsw-alias-button-primary-fill'] = c.btnSolid;
    e['--dsw-alias-button-primary-hover'] = btnHover;
    e['--dsw-alias-button-primary-dimmed'] = btnDimmed;
    e['--dsw-alias-button-contrast-fill'] = c.btnSolid;
    e['--dsw-alias-button-elevated-fill'] = isDark ? c.elevated2 : c.card;
    e['--dsw-alias-button-floating-fill'] = isDark ? c.elevated : c.card;
    e['--dsw-alias-button-floating-hover'] = isDark ? c.elevated2 : mix(c.elevated, c.text, .03);
    e['--dsw-alias-button-ghost-active-fill'] = c.elevated2;
    e['--dsw-alias-button-ghost-active-hover'] = mix(c.elevated2, c.text, .05);
    e['--dsw-alias-button-ghost-active-border'] = mix(c.textDim, c.canvas, isDark ? .55 : .15);
    e['--dsw-alias-button-info-fill'] = c.accent;
    e['--dsw-alias-button-info-hover'] = isDark ? mix(c.accent, '#ffffff', .10) : mix(c.accent, '#000000', .10);
    e['--dsw-alias-button-tool-bar-fill'] = rgba(isDark ? c.elevated : c.panel, isDark ? .85 : .90);
    e['--dsw-alias-button-tool-bar-fill-invisible'] = rgba(isDark ? c.elevated : c.panel, .55);
    e['--dsw-alias-button-tool-bar-hover'] = rgba(isDark ? c.elevated2 : c.elevated, .95);

    e['--dsw-alias-card-fill'] = c.card;
    e['--dsw-alias-card-fill-hover'] = c.cardHover;
    e['--dsw-alias-card-tile-fill'] = isDark ? toneRgba(t, .04) : 'rgba(255,255,255,.55)';
    e['--dsw-alias-interactive-bg-hover'] = toneRgba(t, isDark ? .06 : .05);
    e['--dsw-alias-interactive-bg-active'] = toneRgba(t, isDark ? .10 : .09);
    e['--dsw-alias-interactive-bg-hover-accent'] = rgba(c.accent, isDark ? .18 : .12);
    e['--dsw-alias-interactive-bg-hover-danger'] = rgba(c.err, isDark ? .14 : .10);
    e['--dsw-alias-interactive-bg-hover-solid'] = c.sunken;

    e['--dsw-alias-state-business-primary'] = c.accent;
    e['--dsw-alias-state-business-tertiary'] = mix(c.accent, c.panel, .76);
    e['--dsw-alias-state-success-primary'] = c.ok;
    e['--dsw-alias-state-success-secondary'] = mix(c.ok, '#ffffff', isDark ? .14 : .10);
    e['--dsw-alias-state-success-tertiary'] = mix(c.ok, c.panel, .84);
    e['--dsw-alias-state-warn-primary'] = c.warn;
    e['--dsw-alias-state-warn-secondary'] = mix(c.warn, '#ffffff', isDark ? .16 : .12);
    e['--dsw-alias-state-warn-tertiary'] = mix(c.warn, c.panel, .84);
    e['--dsw-alias-state-warn-label'] = mix(c.warn, '#ffffff', isDark ? .16 : 0);
    e['--dsw-alias-state-error-primary'] = c.err;
    e['--dsw-alias-state-error-secondary'] = mix(c.err, '#ffffff', isDark ? .12 : .08);
    e['--dsw-alias-state-done-primary'] = c.violet;
    e['--dsw-alias-state-idle-primary'] = c.textDim;

    e['--dsw-alias-markdown-citation'] = c.elevated2;
    e['--dsw-alias-markdown-code-block-banner'] = isDark ? mix(c.elevated, c.text, .02) : c.elevated;
    e['--dsw-alias-markdown-code-block'] = isDark ? mix(c.canvas, '#000000', .20) : c.sunken;
    e['--dsw-alias-markdown-code-segment-selected'] = c.elevated2;
    e['--dsw-alias-markdown-code-segment-unselected'] = isDark ? mix(c.canvas, '#000000', .20) : c.sunken;
    e['--dsw-alias-markdown-inline-code'] = mix(c.sunken, c.warn, .05);
    e['--dsw-alias-markdown-placeholder'] = c.elevated;
    e['--dsw-alias-markdown-tag'] = c.elevated;

    e['--dsw-alias-scrollbar-bg-l1'] = toneRgba(t, isDark ? .10 : .14);
    e['--dsw-alias-scrollbar-bg-l2'] = toneRgba(t, isDark ? .16 : .20);
    e['--dsw-alias-scrollbar-hover-l1'] = toneRgba(t, isDark ? .20 : .26);
    e['--dsw-alias-scrollbar-hover-l2'] = toneRgba(t, isDark ? .28 : .34);

    e['--dsw-menu-surface-fill'] = rgba(isDark ? c.elevated : c.panel, isDark ? .94 : .96);
    e['--dsw-alias-menu-group-header-fill'] = rgba(isDark ? c.elevated : c.panel, isDark ? .97 : .98);
    e['--dsw-specific-menu'] = rgba(isDark ? c.elevated : c.panel, isDark ? .94 : .96);
    e['--dsw-specific-sidebar-fill'] = c.chrome;
    e['--dsw-specific-sidebar-nav-item-active'] = c.elevated2;
    e['--dsw-specific-sidebar-nav-item-active-accent'] = mix(c.elevated2, c.text, isDark ? .04 : .05);
    e['--dsw-specific-selector'] = c.elevated2;
    e['--dsw-specific-tip'] = mix(c.sunken, c.warn, .03);
    e['--dsw-specific-bubble'] = isDark ? c.card : c.panel;
    e['--dsw-specific-bubble-highlight'] = c.elevated2;
    e['--dsw-specific-input-major'] = isDark ? c.panel : c.card;
    e['--dsw-specific-login-input'] = c.sunken;
    e['--dsw-specific-guide-hero'] = c.elevated2;
    e['--dsw-specific-file-upload-track'] = toneRgba(t, .08);
    e['--dsw-specific-sidebar-right-flash'] = isDark ? mix(c.text, '#ffffff', .40) : '#ffffff';

    e['--dsw-alias-toast-bg'] = toastBg;
    e['--dsw-alias-toast-label'] = toastLabel;
    e['--dsw-alias-toast-action'] = mix(c.accent, '#ffffff', .20);
    e['--dsw-alias-tooltip-bg'] = toastBg;
    e['--dsw-alias-tooltip-label'] = toastLabel;
    e['--dsw-alias-hovercard-bg'] = hoverBg;
    e['--dsw-alias-hovercard-label-primary'] = hoverLabel;
    e['--dsw-alias-hovercard-label-secondary'] = mix(hoverLabel, hoverBg, .30);
    e['--dsw-alias-hovercard-label-tertiary'] = mix(hoverLabel, hoverBg, .50);
    e['--dsw-alias-hovercard-state-done'] = c.violet;
    e['--dsw-alias-hovercard-state-error'] = c.err;

    e['--dsw-alias-code-diff-added'] = rgba(c.ok, isDark ? .16 : .12);
    e['--dsw-alias-code-diff-deleted'] = rgba(c.err, isDark ? .16 : .12);
    e['--dsw-alias-file-diff-added-bg'] = mix(c.ok, c.panel, isDark ? .90 : .88);
    e['--dsw-alias-file-diff-added-gutter'] = mix(c.ok, c.panel, .94);
    e['--dsw-alias-file-diff-added-marker'] = c.ok;
    e['--dsw-alias-file-diff-deleted-bg'] = mix(c.err, c.panel, isDark ? .90 : .88);
    e['--dsw-alias-file-diff-deleted-gutter'] = mix(c.err, c.panel, .94);
    e['--dsw-alias-file-diff-deleted-marker'] = c.err;

    e['--dsw-alias-illustration-background'] = isDark ? mix(c.panel, c.elevated, .5) : c.elevated;
    e['--dsw-alias-illustration-backing'] = c.elevated2;
    e['--dsw-alias-illustration-detail'] = mix(c.textDim, c.canvas, .25);
    e['--dsw-alias-illustration-surface'] = mix(c.elevated2, c.text, .03);
    e['--dsw-alias-chart-messages'] = c.accent;
    e['--dsw-alias-chart-system'] = c.textDim;
    e['--dsw-alias-chart-tools'] = c.violet;
    e['--dsw-alias-trajectory-accent'] = c.accent;
    e['--dsw-alias-switch-thumb'] = mix(c.textDim, c.canvas, .20);
    e['--dsw-alias-bg-document-selection'] = rgba(c.accent, isDark ? .24 : .22);

    e['--dsw-static-blue-300'] = b300;
    e['--dsw-static-blue-400'] = b400;
    e['--dsw-static-blue-450'] = b450;
    e['--dsw-static-blue-500'] = c.accent;
    e['--dsw-static-blue-600'] = b600;
    e['--dsw-static-blue-800'] = b800;
    e['--dsw-static-blue-900'] = b900;
    e['--dsw-static-blue-950'] = b950;
    e['--dsw-static-deepseek-400'] = b400;
    e['--dsw-static-deepseek-450'] = b450;
    e['--dsw-static-deepseek-500'] = c.accent;
    e['--dsw-static-deepseek-800'] = b800;

    e['--dsw-alias-json-tree-hover'] = toneRgba(t, isDark ? .05 : .04);
    e['--dsw-alias-json-tree-icon'] = c.textDim;
    e['--dsw-alias-json-tree-keyword'] = c.accent;
    e['--dsw-alias-json-tree-number'] = c.warn;
    e['--dsw-alias-json-tree-property'] = c.violet;
    e['--dsw-alias-json-tree-punctuation'] = label2;
    e['--dsw-alias-json-tree-string'] = c.ok;
    e['--dsw-alias-label-deep-diving'] = isDark ? mix(c.accent, '#ffffff', .35) : mix(c.accent, '#ffffff', .15);
    e['--dsw-alias-label-deep-diving-shimmer'] = rgba(c.accent, isDark ? .55 : .45);
    e['--dsw-alias-turn-trigger-bg'] = toneRgba(t, isDark ? .06 : .05);
    e['--dsw-alias-turn-trigger-bg-hover'] = toneRgba(t, isDark ? .10 : .09);

    // 引擎形态：投影 / 浮层 / 角形 与外壳同一套语言
    var depth = c.depth || 'soft';
    var st = toneRgba(t, isDark ? .07 : .11);
    if (depth === 'flat') {
      // 纸本：不投阴影，只用一根细线把层与层分开
      e['--dsw-elevation-stroke-color'] = st;
      e['--dsw-elevation-stroke'] = '0 0 0 1px ' + st;
      e['--dsw-elevation-panel'] = '0 0 0 1px ' + st;
      e['--dsw-elevation-prominent'] = '0 0 0 1px ' + toneRgba(t, isDark ? .14 : .18);
      e['--dsw-elevation-soft'] = '0 0 0 1px ' + st;
      e['--dsw-shadow-lv1'] = '0 0 0 1px ' + st;
      e['--dsw-shadow-lv1-blur'] = '0 0 0 1px ' + st;
      e['--dsw-shadow-lv2'] = '0 0 0 1px ' + toneRgba(t, isDark ? .12 : .16);
      e['--dsw-shadow-lv3'] = '0 0 0 1px ' + toneRgba(t, isDark ? .16 : .20);
    } else if (depth === 'glow') {
      // 玉石：大范围柔影 + 顶部内高光
      e['--dsw-elevation-stroke-color'] = toneRgba(t, isDark ? .10 : .14);
      e['--dsw-elevation-stroke'] = 'inset 0 1px 0 ' + (isDark ? toneRgba(t, .06) : 'rgba(255,255,255,.9)') + ', 0 0 0 1px ' + toneRgba(t, isDark ? .10 : .14);
      e['--dsw-elevation-panel'] = '0 18px 44px -28px ' + toneRgba(s, isDark ? .9 : .30) + ', 0 0 0 1px ' + toneRgba(t, isDark ? .10 : .14);
      e['--dsw-elevation-prominent'] = '0 26px 64px -28px ' + toneRgba(s, isDark ? .95 : .38) + ', 0 0 0 1px ' + toneRgba(t, isDark ? .14 : .18);
      e['--dsw-elevation-soft'] = '0 12px 30px -22px ' + toneRgba(s, isDark ? .8 : .22);
      e['--dsw-shadow-lv1'] = '0 2px 6px -2px ' + toneRgba(s, isDark ? .55 : .14);
      e['--dsw-shadow-lv1-blur'] = '0 8px 22px -10px ' + toneRgba(s, isDark ? .60 : .16);
      e['--dsw-shadow-lv2'] = '0 6px 16px -4px ' + toneRgba(s, isDark ? .60 : .16) + ', 0 2px 6px -2px ' + toneRgba(s, isDark ? .50 : .12);
      e['--dsw-shadow-lv3'] = '0 18px 48px -12px ' + toneRgba(s, isDark ? .85 : .24) + ', 0 0 0 1px ' + toneRgba(t, isDark ? .10 : .14);
    } else {
      // 工具面板：克制的中性投影
      e['--dsw-elevation-stroke-color'] = st;
      e['--dsw-elevation-stroke'] = '0 0 0 0.5px ' + st;
      e['--dsw-elevation-panel'] = '0 0 0 0.5px ' + st + ', 0 3px 8px 0 ' + toneRgba(s, isDark ? .30 : .06);
      e['--dsw-elevation-prominent'] = '0 0 0 0.5px ' + st + ', 0 6px 18px -4px ' + toneRgba(s, isDark ? .40 : .12);
      e['--dsw-elevation-soft'] = '0 0 0 0.5px ' + st + ', 0 4px 14px 0 ' + toneRgba(s, isDark ? .26 : .06);
      e['--dsw-shadow-lv1'] = '0 1px 3px 0 ' + toneRgba(s, isDark ? .40 : .08);
      e['--dsw-shadow-lv1-blur'] = '0 4px 12px 0 ' + toneRgba(s, isDark ? .30 : .05);
      e['--dsw-shadow-lv2'] = '0 2px 8px 0 ' + toneRgba(s, isDark ? .40 : .08) + ', 0 1px 3px 0 ' + toneRgba(s, isDark ? .30 : .06);
      e['--dsw-shadow-lv3'] = '0 12px 32px -8px ' + toneRgba(s, isDark ? .70 : .16) + ', 0 0 0 1px ' + toneRgba(t, .06);
    }
    e['--dsw-corner-shape'] = depth === 'flat' ? 'square' : depth === 'glow' ? 'superellipse(1.8)' : 'superellipse(1.2)';
    return e;
  }

  // ---------- 一次性展开：每套皮肤 × 深/浅 ----------
  var CATALOG = {};
  SKINS.forEach(function (def) {
    CATALOG[def.id] = {
      id: def.id,
      name: def.name,
      desc: def.desc,
      core: def.core,
      vars: { dark: shellVars(def.core.dark, true), light: shellVars(def.core.light, false) },
      engine: { dark: engineVars(def.core.dark, true), light: engineVars(def.core.light, false) }
    };
  });

  function byId(id) { return CATALOG[id] || CATALOG[DEFAULT_ID]; }
  function list() {
    return SKINS.map(function (d) { return { id: d.id, name: d.name, desc: d.desc }; });
  }

  // ---------- 浏览器侧：应用 / 持久化 / 切换器 ----------
  var state = { id: DEFAULT_ID, mode: 'light' };
  var isBrowser = typeof document !== 'undefined';

  function resolveMode() {
    var v = null;
    try { v = localStorage.getItem(THEME_KEY); } catch (e) { /* 可静默：隐私模式读不到 localStorage，回落默认主题 */ }
    if (v !== 'dark' && v !== 'light' && v !== 'system') {
      // 兼容老键：light / system 保留，其余落到浅色（与 renderer.js 的迁移口径一致）
      try {
        var legacy = localStorage.getItem('guiTheme');
        v = (legacy === 'light' || legacy === 'system') ? legacy : 'light';
      } catch (e2) { v = 'light'; }
    }
    if (v === 'system') {
      try { return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'; }
      catch (e3) { return 'light'; }
    }
    return v === 'dark' ? 'dark' : 'light';
  }

  function savedId() {
    try {
      var v = localStorage.getItem(SKIN_KEY);
      return CATALOG[v] ? v : DEFAULT_ID;
    } catch (e) { return DEFAULT_ID; }
  }

  function current() {
    var def = byId(state.id);
    return {
      id: def.id,
      name: def.name,
      desc: def.desc,
      mode: state.mode,
      core: def.core[state.mode],
      vars: def.vars[state.mode],
      engine: def.engine[state.mode]
    };
  }

  function clearVars(root, vars) {
    Object.keys(vars).forEach(function (k) { root.style.removeProperty(k); });
  }

  function apply(id, opts) {
    opts = opts || {};
    var def = byId(id);
    state.id = def.id;
    state.mode = (document && document.documentElement.dataset.theme === 'dark') ? 'dark' : 'light';
    // 深浅可能还没写进 dataset（head 里首跑）：以 THEME_KEY 为准
    if (!document.documentElement.dataset.theme) state.mode = resolveMode();
    var root = document.documentElement;
    var vars = def.vars[state.mode];
    clearVars(root, def.vars.dark);
    Object.keys(vars).forEach(function (k) { root.style.setProperty(k, vars[k]); });
    root.dataset.skin = def.id;
    if (!opts.noSave) {
      try { localStorage.setItem(SKIN_KEY, def.id); } catch (e) { /* 可静默：隐私模式写不了 localStorage，本次不持久化 */ }
    }
    if (!opts.silent) {
      try {
        document.dispatchEvent(new CustomEvent('wb:skin', { detail: { id: def.id, mode: state.mode } }));
      } catch (e2) { /* 可静默：老内核没有 CustomEvent 构造器，跳过事件通知 */ }
    }
  }

  // 深浅切换后由 renderer.js 调用：重铺当前皮肤的对应一套值
  function refresh() {
    state.mode = (document.documentElement.dataset.theme === 'dark') ? 'dark' : 'light';
    apply(state.id, { silent: false, noSave: true });
  }

  function mountPicker() {
    if (document.getElementById('btn-skin')) return;
    var themeBtn = document.getElementById('btn-theme');
    var host = themeBtn && themeBtn.parentNode;
    if (!themeBtn || !host) return;
    var btn = document.createElement('button');
    btn.className = 'tb-btn tb-tools';
    btn.id = 'btn-skin';
    btn.type = 'button';
    btn.title = '皮肤：整套配色（外壳 + 引擎一起换）';
    btn.setAttribute('aria-haspopup', 'true');
    btn.setAttribute('aria-expanded', 'false');
    btn.textContent = '🎨';
    host.insertBefore(btn, themeBtn);

    var pop = null;
    function close() {
      if (!pop) return;
      pop.remove();
      pop = null;
      btn.setAttribute('aria-expanded', 'false');
      document.removeEventListener('click', onDoc, true);
      document.removeEventListener('keydown', onKey, true);
    }
    function onDoc(ev) { if (pop && !pop.contains(ev.target) && !btn.contains(ev.target)) close(); }
    function onKey(ev) { if (ev.key === 'Escape') close(); }
    function item(def) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'skin-item' + (def.id === state.id ? ' on' : '');
      b.setAttribute('role', 'menuitemradio');
      b.setAttribute('aria-checked', def.id === state.id ? 'true' : 'false');
      var core = CATALOG[def.id].core[state.mode];
      var sw = document.createElement('span');
      sw.className = 'skin-swatch';
      [core.canvas, core.card, core.accent].forEach(function (col) {
        var dot = document.createElement('i');
        dot.className = 'skin-dot';
        dot.style.background = col;
        sw.appendChild(dot);
      });
      var meta = document.createElement('span');
      meta.className = 'skin-meta';
      var nm = document.createElement('b');
      nm.className = 'skin-name';
      nm.textContent = def.name;
      var ds = document.createElement('small');
      ds.className = 'skin-desc';
      ds.textContent = def.desc;
      meta.appendChild(nm);
      meta.appendChild(ds);
      var tick = document.createElement('span');
      tick.className = 'skin-tick';
      tick.textContent = def.id === state.id ? '✓' : '';
      b.appendChild(sw);
      b.appendChild(meta);
      b.appendChild(tick);
      b.addEventListener('click', function () {
        apply(def.id);
        close();
      });
      return b;
    }
    function open() {
      close();
      pop = document.createElement('div');
      pop.className = 'skin-pop';
      pop.setAttribute('role', 'menu');
      pop.setAttribute('aria-label', '皮肤');
      var hd = document.createElement('div');
      hd.className = 'skin-pop-hd';
      hd.textContent = '皮肤';
      pop.appendChild(hd);
      var box = document.createElement('div');
      box.className = 'skin-list';
      list().forEach(function (d) { box.appendChild(item(d)); });
      pop.appendChild(box);
      var foot = document.createElement('div');
      foot.className = 'skin-pop-foot';
      foot.textContent = '深浅在 ⋯ →「外观」里切';
      pop.appendChild(foot);
      document.body.appendChild(pop);
      var r = btn.getBoundingClientRect();
      pop.style.top = (r.bottom + 5) + 'px';
      pop.style.right = Math.max(8, window.innerWidth - r.right) + 'px';
      btn.setAttribute('aria-expanded', 'true');
      setTimeout(function () {
        document.addEventListener('click', onDoc, true);
        document.addEventListener('keydown', onKey, true);
      }, 0);
    }
    btn.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (pop) close(); else open();
    });
  }

  if (isBrowser) {
    // 1. 先定深浅再铺皮肤：都发生在 <head> 里，首帧就是对的
    state.mode = resolveMode();
    if (!document.documentElement.dataset.theme) {
      document.documentElement.dataset.theme = state.mode;
    }
    apply(savedId(), { silent: true, noSave: true });
    // 2026-12-03：把挂载函数放出去，外壳 initTheme 会再调一次兜底
    //   （本文件在 <head>，DOMContentLoaded 的注册顺序 / 早期异常都可能让 🎨 没挂上）
    window.__wbSkinPicker = mountPicker;
    // 2. 顶栏切换器：等 DOM 就绪
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', mountPicker);
    } else {
      mountPicker();
    }
  }

  return {
    SKINS: SKINS,
    CATALOG: CATALOG,
    CORE_KEYS: CORE_KEYS,
    SKIN_KEY: SKIN_KEY,
    DEFAULT_ID: DEFAULT_ID,
    list: list,
    byId: byId,
    apply: apply,
    refresh: refresh,
    current: current,
    currentDef: function () { return byId(state.id); },
    mode: function () { return state.mode; },
    shellVars: shellVars,
    engineVars: engineVars
  };
});
