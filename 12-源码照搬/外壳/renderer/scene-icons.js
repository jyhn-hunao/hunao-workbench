// ── 场景图标登记表（单处权威）───────────────────────────────────────────────
// 2026-11-13：场景加到第 7 个，图标不够用了 —— 原来每个图标都是一段手写 SVG，而且要写在两个
// 地方（外壳 renderer.js 的 ICONS、热更新层 renderers.js 的 SCENARIO_ICONS）；**没登记的场次
// 一律退回同一个 🧩**，「胡闹的大肥鱼」和「社交」就是这么顶上了同一枚图标，分不出来。
//
// 现在的规矩（新场景照这个办）：
//   ① 常规场景 → 从本地图标库取：`renderer\assets\icons\*.svg`（Lucide 抓下来的一份，见同目录
//      README.md；脚本 `scripts\icon-library.mjs` 生成），**这里登记场景 id → 图标名**；
//   ② 要品牌感 / 官方 logo 的（同花顺、B站、抖音…）→ 仍然走 renderers.js 的
//      SCENARIO_ICONS（手绘 SVG 或 <img> 官方图），它优先；
//   ③ 第 ③ 层：两个都没有 ⇒ 从「兜底池」里领一个**还没被占用**的图标（见 pickUnused），
//      所以两个场景绝不会顶同一枚图；check-gui.mjs 会把"没登记"直接报成 FAIL，催你补登记。
//
// 这层是纯数据 + 纯函数，两个渲染层共用：外壳 renderer.js 建标签时调 markupOf()，
// 热更新层 renderers.js 的 decorateScenarioIcons() 也调它（同一份数据，不再两边各写一份）。
(function () {
  var DIR = 'assets/icons/';          // 相对 renderer\ —— 和 assets\webai\ 那套一样，别写绝对路径

  // 场景 id → Lucide 图标名（图标名去 https://lucide.dev/icons 搜）
  // ⛔ 'pet'（胡闹的大肥鱼）不在这张表里登记（2026-11-27）：Lucide 那条细线鱼不像她本人，
  //   换成她自己的 Q 版立绘图标（透明 PNG，assets\pet-icon.png），那份走 renderers.js 的
  //   SCENARIO_ICONS['pet']（手绘图/官方图那一层优先）—— 登记表只放 Lucide 库图标。
  var MAP = {
    'social': 'message-circle-more', // 社交：气泡 + 三个点 = 多平台通道 / 合并消息流（16px 下最认得出）
    'console': 'layers',            // 工作台控制台：一层层的栈 = 开关 / 记忆 / 自检 / 通道 五组归一处
    // 2026-12-01 补登记：此前这 5 个全从兜底池按顺序领，落到 shapes / box / sparkles 这类
    //   与语义无关的通用形，16px 下互相分不出（测试只拦「两枚撞一起」，拦不住「都不像」）。
    'life': 'leaf',                 // 生活：过日子那摊 —— 看她看的东西、学她学的东西
    'memory': 'database',           // 记忆：库 + 检索 + 衰减，形状本身就说明是「存东西的地方」
    'code-dev': 'folder-code',      // 程序开发：项目目录里改代码，面板就是文件 / Git / 预览三件套
    'pc-cleanup': 'monitor',        // 本地电脑：整台机器，扫的是盘、清的是缓存
    'self-review': 'clipboard-check', // 自我复盘：一件事干完回头核对，勾掉才算完
    'stock': 'gauge'                // 股市：盘面读数（本地图标库没有蜡烛图，用仪表盘那枚，语义最接近「盯盘」）
  };

  // 兜底池：未登记的场景按标签顺序各领一个没被占用的，避免两枚图撞在一起
  // （这几个图标也都落地在 assets\icons\ 里，由 scripts\icon-library.mjs 抓取）
  // 2026-12-01：池里的 layers 与 MAP 的 console 撞名，换成 network —— 池子只放「还没人占的」。
  var POOL = ['shapes', 'network', 'box', 'sparkles', 'circle-dot', 'radar'];

  // 图标位统一尺寸：17px（与手绘 SVG 那批一致；CSS 里 .tab-ico-img.tab-ico-svg 去掉圆角底/描边环）
  function markup(name) {
    if (!name) return '';
    return '<img class="tab-ico-img tab-ico-svg" src="' + DIR + name + '.svg" width="17" height="17" alt="">';
  }

  function nameOf(id) { return (id && MAP[id]) || ''; }

  window.WB_SCENE_ICONS = {
    dir: DIR,
    map: MAP,
    pool: POOL,
    name: nameOf,                    // 场景 id → 图标名（没登记返回 ''）
    markup: markup,                  // 图标名 → 图标位的整段标记（<img …>）
    markupOf: function (id) { return markup(nameOf(id)); },
    pickUnused: function (taken) {   // taken = 已被占用的图标名集合；返回一个没被占的（池用完返回 ''）
      var used = taken || {};
      for (var i = 0; i < POOL.length; i++) { if (!used[POOL[i]]) return POOL[i]; }
      return '';
    }
  };
})();
