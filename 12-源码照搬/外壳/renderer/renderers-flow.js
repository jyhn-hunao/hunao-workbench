// 渲染分区 · flow（从 renderers.js 拆出 · 2026-11-27 · M2）
//
// 本组面板：flow
// 为什么按领域一个文件：renderers.js 已 2.9 万行，改一个面板就是一整文件 diff；
//   同领域的面板一起改、一起 review、一起回滚，比一个类型一个碎文件好找。
//
// ⚠ 本文件**不声明** var renderers = {}（那是 renderers.js 的活），只往上面挂 type；
// ⚠ 顶层声明一律 function，不用 const/let —— ⟳ 会带时间戳重复加载本文件，重复声明会直接报错；
// ⚠ 加载顺序：renderers.js 在前（建对象 + 共享 helper），本文件在后（挂 type）。
//
// ============ flow：流程画布（节点 + 连线，用来自建工作流） ============
// 首个用户：视频工作流场景的左下窗口（原来是「预留」位，2026-09-20 用户要求改成画布：
// "可以新建节点搭建流程图，为自己搭建工作流做准备"）。
// 这是**通用节点画布**，但每个节点都绑一个**真实文件**（用户 2026-09-20 第二轮定的规矩）：
//   节点 = { id, type, name, desc, path, x, y }，连线 = { id, from, to }
//   type   当前只有 'text'（文案）：一个 .md / .txt 文件，双击就摊在「预览面板」里改
//   name   节点名（默认「文案」，右键可改成「小猫视频文案」这样便于辨认）
//   desc   一句话说明（显示在节点第二行）
//   path   真实文件全路径（写到文件名）。填了就自动对接：双击节点 = 打开这个文件
// 为什么"节点 = 文件"：用户要的是"每个节点对应一个程序/一份东西，双击就把它调出来"，
//   而这份东西必须是**文件**——AI 认文件、人认文件、剪映/ComfyUI 也认文件，
//   画布存的只是"图和路径"，内容永远在磁盘上（文件才是长期记忆）。
//
// 节点类型**一次只加一个**（用户要求"一个个来"；2026-09-21 长到 **15 种**，并分成**四类**）：
//   加新类型 = 往 FLOW_TYPES 里加一行（**只要把 `cat` / `kind` / `sides` 写对**）；
//   分类的四处呈现（四个「＋ …节点 ▾」入口 / 卡片左侧的 2px 类色条 / 工具栏右边的小字统计 /
//   空白右键菜单的分组小标题）全部按 `cat` 现算 ⇒ **加类型只改 FLOW_TYPES，别的地方一个字都不用动**。
//
// 为什么自己写、不引 react-flow / litegraph：工作台是"零构建 + 单文件渲染器 + ⟳ 热更"，
// 引库要么联网要么加打包步骤，跟这套约定冲突；节点画布本身几百行就够，以后长成自己的也更顺。
//
// 交互（用户 2026-09-20 定）：单击 = 选中；**双击 = 把节点对应的东西摊到预览面板**；
//   **右键 = 编辑节点 / 删除**；空白拖动 = 平移；滚轮 = 缩放；双击空白 = 加节点；
//   拖节点右边 ● 到另一个节点 = 连线；选中 + Delete = 删。
//
// 图存哪儿：localStorage（键 app.flow.<面板id>，格式 {v:2,...}）——图是"视图"，不是内容；
//   内容在 path 指向的文件里。⟳ / 切场景 / 重启 GUI 图都还在；**别改面板 id**（换了 id = 换键 = 丢图）。
//   要给 AI 看：点「⧉ Markdown」复制，粘到 AI 面板让它落进项目信息。
/* global WEB_AI, el, flowFindView, flowPathParts, isLightTheme, panelPartition, renderers, wbWarn */
var FLOW_KINDS = [];   // v1 遗留（老图里有 kind 字段），新代码不用；保留空数组防止旧引用报错
// ---- 节点分类（2026-09-21 用户先定三类，同日再拍板加第四类「方式节点」）----
// 为什么分这四类（不是分着好看，是它们**在图里的角色**根本不同）：
//   内容节点 content =「做出来的东西」：文案 / 视频 / 图片 / 音频。双击摊到预览面板里看和改；
//                     它自己的字段（段落 / 起止秒 / 情节 / 用途）就是给 AI 会话看的"这份东西要长成什么样"。
//   方式节点 method  =「**怎么做**」：HTML 模板 / 固定流程预设。★注意：HTML 是"怎么做"，**不是产出物**★
//                     （2026-09-21 用户把它从内容类挪过来的）；它连上谁 = 告诉那个工具/会话按这份做法去做。
//   工具节点 tool    =「用啥干」：一个**能干活的东西**（本机服务 / 软件 / 免费的网页版 AI）。
//   看板节点 board   =「看状态用」：不产出东西，只把某个服务的现状摊出来（现在只有 ComfyUI 控制台）。
// 图的三条铁律（用户 2026-09-21 拍板的画法，跟三种线型一一对应）：
//   **横向 = 时间**（内容节点从左到右连成主线）·**纵向在下 = 产法**（工具/方式在下往上产出）·**上方 = 依据**（素材/参考供上来）。
// ⚠ 以后加新类型：**只往 FLOW_TYPES 里加一行、把 `cat` 写对**就行 ——「＋ …节点 ▾」入口、
//   卡片左侧那条 2px 类色条、工具栏右边的小字统计、空白右键菜单的分组小标题，四处全是按 cat 现算的，不会漏。
//   顺序 = 用户口述的顺序（内容 → 方式 → 工具 → 看板）：工具栏四个入口、统计小字、空白菜单分组**共用这一个顺序**，
//   免得"菜里一个序、统计里另一个序"（老版本 FLOW_CATS 与 FLOW_ADD_ORDER 故意不同序，本批统一了）。
var FLOW_CATS = [
  { id: 'content', name: '内容节点', color: '#4f8cff', colorLight: '#2563eb', hint: '做出来的东西（文案 / 视频 / 图片 / 音频）：双击摊到预览面板里看和改，字段里写清"要什么样"' },
  { id: 'method', name: '方式节点', color: '#c084fc', colorLight: '#7c3aed', hint: '**怎么做**（HTML 模板 / 固定流程预设）：HTML 是"方式"不是产出物；连上谁 = 让谁按这份做法去做' },
  { id: 'tool', name: '工具节点', color: '#34c98f', colorLight: '#0f8f5f', hint: '能干活的东西（本机服务 / 软件 / 免费网页版 AI）：内容节点连到它 = 告诉 AI 会话用这个方式来' },
  { id: 'board', name: '看板节点', color: '#e5b355', colorLight: '#a16207', hint: '看状态用的：不产出东西，只把某个服务的现状摊出来；以后还有别的看板再往里加' },
  // ★2026-09-26★ 用户点名："加一个文件夹节点叫『项目文件夹』，双击打开所在文件夹" —— 归这一类：
  //   一条工作流（素材 → 稿子 → 成片）**全放同一个文件夹**，接着干、查进度都只认它 ⇒ 它是"位置"，不是产出物。
  { id: 'place', name: '位置节点', color: '#e0b341', colorLight: '#92400e', hint: '东西放在哪：双击**直接打开那个文件夹**（资源管理器）—— 一条工作流的全部产物都在同一个文件夹里，方便查看与继续' }
];
// 工具栏那四个「＋ …节点 ▾」入口从左到右的顺序（用户 2026-09-21 点的：内容 / 方式 / 工具 / 看板）。
// 与 FLOW_CATS 同序（本批统一，见上面那条注释）；以后加分类，两处都要看一眼（漏了这里 = 新分类在工具栏上没有入口）。
var FLOW_ADD_ORDER = ['content', 'method', 'tool', 'board', 'place'];   // ★2026-09-26★ 末尾加"位置节点"（放最后：前四个按钮的位置不动）
function flowCat(id) {
  for (var i = 0; i < FLOW_CATS.length; i++) if (FLOW_CATS[i].id === id) return FLOW_CATS[i];
  // 认不出来的一律当内容节点（内容节点是兜底语义，最不容易误导）。
  // ⚠ 这里**按 id 找**而不是取最后一个：FLOW_CATS 现在最后一项是"看板"，取最后一个就把兜底换人了。
  for (var j = 0; j < FLOW_CATS.length; j++) if (FLOW_CATS[j].id === 'content') return FLOW_CATS[j];
  return FLOW_CATS[0];
}
function flowCatOf(t) { return flowCat(t && t.cat); }
// 类别色按主题取：浅色下用深一档的同色相，否则 2px 色条与描边在白底上发飘
function flowCatColor(c) {
  if (!c) return '#4f8cff';
  return isLightTheme() && c.colorLight ? c.colorLight : c.color;
}
// 某一类里现在有哪些类型（顺序 = FLOW_TYPES 里的顺序）：四个添加入口和「用什么方式生成」下拉都靠它
function flowTypesOfCat(catId) {
  var out = [];
  for (var i = 0; i < FLOW_TYPES.length; i++) if (FLOW_TYPES[i].cat === catId) out.push(FLOW_TYPES[i]);
  return out;
}
// 「用什么方式生成」这个下拉的选项 = **所有工具节点的名字** + 一个「未定」。
// 为什么不写死一张列表（用户口述的那 8 个名字确实能写死）：以后往工具节点那类里再加一个类型，
//   下拉会自动多一项、和菜单里的分类天然一致 —— 少一处"加了类型忘了改下拉"的坑。
// ⚠ 2026-09-26 起**没有任何类型**用这个下拉了（video 的「用什么方式生成」改成认连线，见那个类型的注释），
//   函数留着当通用能力：真要再用，就在类型行里写 `pick: { key: '…', label: '…', from: 'tool' }`。
function flowMethodOptions() {
  var out = ['未定'];
  flowTypesOfCat('tool').forEach(function (t) { out.push(t.name); });
  return out;
}
// ---- 三种线型（2026-09-21 用户逐条点名的画法，★本批最关键的一块★）----
// 用户在画布上说的话：「主线用粗实线加箭头，方式线换个颜色不要用虚线加箭头，依据线用虚线加箭头，
//   这个箭头是从哪里指向哪里就在哪里」。三句话对应三件事：
//   ① 线宽：主线明显更粗（3px），另两种细（1.6~1.8）；② 方式线**实线 + 换颜色**（方式类的紫 #c084fc），
//      **不许虚线**（虚线是"依据"的记号，用了就分不出来）；③ 箭头**只画在被指向的那一端**。
// 数据：边上加 `kind` 字段（'seq' | 'how' | 'dep'）。老图没有这个字段 ⇒ 按两端分类**推断**（见 flowInferKind），
//   推断结果**只影响显示、绝不写回 localStorage** —— 老图必须能照原样开、拖、删，不能因为我们升级就被改写。
var FLOW_WIRES = [
  { id: 'seq', name: '主线', hint: '时间顺序：成片的段落按这条线往下走（从"开头"到"结尾"）' },
  { id: 'how', name: '方式', hint: '用这个把它做出来：工具/方式节点在下往上产出' },
  { id: 'dep', name: '依据', hint: '供给/依据：文案、分镜表、参考图、BGM 这一路' }
];
var FLOW_WIRE_STYLE = {
  seq: { w: 3, dash: '', color: '#7d8cb2', colorLight: '#475569' },     // 主线：粗实线
  how: { w: 1.8, dash: '', color: '#c084fc', colorLight: '#7c3aed' },   // 方式：实线
  dep: { w: 1.6, dash: '6 4', color: '#8b93a7', colorLight: '#64748b' } // 依据：虚线
};
function flowWireStyle(k) {
  const s = FLOW_WIRE_STYLE[k] || FLOW_WIRE_STYLE.dep;
  return { w: s.w, dash: s.dash, color: isLightTheme() && s.colorLight ? s.colorLight : s.color };
}
// 线型的名字（人话，用在提示语和右键菜单上）。认不出来的一律按"依据"算（跟 flowWireStyle 的兜底一致）。
function flowWireName(k) {
  for (var i = 0; i < FLOW_WIRES.length; i++) if (FLOW_WIRES[i].id === k) return FLOW_WIRES[i].name;
  return FLOW_WIRES[FLOW_WIRES.length - 1].name;
}
// 这条边现在算哪一型：**存了就以存的为准**（用户在气泡/右键里选过 = 用户说了算），没存才推断。
function flowWireKind(e, a, b) {
  return (e && FLOW_WIRE_STYLE[e.kind]) ? e.kind : flowInferKind(a, b);
}
// 老图（没有 kind 的边）怎么推断 —— 用户给的规则：到"内容"、来自"工具/方式" ⇒ how；内容→内容 ⇒ seq；其余 ⇒ dep。
// ⚠ 这是**纯显示层**的推断：不写回 localStorage（除非用户真的动手改过那一条线）。
function flowInferKind(a, b) {
  var ca = flowCatOf(flowType(a && a.type)).id, cb = flowCatOf(flowType(b && b.type)).id;
  if (cb === 'content' && (ca === 'tool' || ca === 'method')) return 'how';
  if (ca === 'content' && cb === 'content') return 'seq';
  return 'dep';
}
// 落点方位 → 线型（"方位自动判线型"那张表的唯一实现处）：
//   右口 ⇒ 主线（横向 = 时间）· 下口 ⇒ 方式（纵向在下 = 产法）· 上口 ⇒ 依据（上方 = 依据）。
//   左口用户没点名，按"主线从左边进来"算 seq（横向的入口，不是纵向）—— 这条是补的，报告里点出来了。
function flowKindFromSide(side) {
  return side === 'b' ? 'how' : (side === 't' ? 'dep' : 'seq');
}
// 箭头（★只画在指向端★）：尖端贴在被指向节点的端口锚点上、**朝节点里指**，尾巴朝线那一侧。
// 用一根自己算坐标的三角 path，不用 SVG <marker>：marker 的坐标在 jsdom 里读不出来，
//   而"箭头到底在哪一端"正是本批必须能被探针断言的东西（marker 会让这条断言变成"看代码猜"）。
function flowArrowD(p2, len, wid) {
  var dx = (p2.dx || 0), dy = (p2.dy || 0);              // 锚点法线朝外 = 线伸过来的那一侧
  // 底边落在**线的这一侧（节点外）**、尖端顶在锚点上朝节点里指 ⇒ 箭头方向 = 线的走向。
  // ★坑（2026-09-22 用户报「连线的箭头是反的」）：当初写成 -(p2.dx)，底边伸进节点里、
  //   尖端反而朝线尾 ⇒ 每根箭头都反着画。探针已加"底边与控制点同侧"的断言钉住。
  var n = Math.sqrt(dx * dx + dy * dy) || 1; dx /= n; dy /= n;
  var bx = p2.x + dx * len, by = p2.y + dy * len;        // 底边中点（在线的这一侧）
  var px = -dy, py = dx;                                 // 底边的垂直方向
  return 'M ' + p2.x + ' ' + p2.y
    + ' L ' + (bx + px * wid) + ' ' + (by + py * wid)
    + ' L ' + (bx - px * wid) + ' ' + (by - py * wid) + ' Z';
}
// ---- 图标位（2026-09-21 用户要求「网页ai的图标用官网图标」）----
// 有点的：类型表里有 `img`（官网图标，相对 renderer\ 的路径）就渲染 <img>；没有就渲染 `icon` 单字。
// 两个坑，都是"以后加图片图标时会踩的"：
//   ① render() 调得很勤（选中 / 拖动 / 探活 / 统计都会调）⇒ **不能每次都重建 <img>**，
//      否则图片被反复重载、图标一闪一闪。所以用 host.dataset.ico 记住"现在渲染的是什么"，没变就一个字都不动。
//   ② 图挂了（文件被挪走 / 路径写错）必须**退回单字**，而且要记住这次失败、不再重试 ——
//      否则每次 render 都会再拉一次坏图，还留一个空白图标位给人猜。
//      `icon` 单字就是为这一刻留的兜底，别删。
var flowIconFailed = {};
function flowIconKey(t) {
  return (t && t.img && !flowIconFailed[t.img]) ? 'img:' + t.img : 'txt:' + ((t && t.icon) || '');
}
function flowIconInto(host, t, cls) {
  if (!host) return;
  var want = flowIconKey(t);
  if (host.dataset.ico === want) return;
  host.dataset.ico = want;
  host.textContent = '';
  if (want.indexOf('img:') === 0) {
    var src = want.slice(4);
    var im = document.createElement('img');
    im.className = cls || 'flow-node-img';
    im.src = src;
    im.alt = '';                 // 装饰性图标：别让读屏念文件名
    im.draggable = false;        // 拖节点时别让浏览器变成"拖这张图"
    im.addEventListener('error', function () {
      flowIconFailed[src] = true;   // 这次 ⟳ 生命周期内不再试（⟳ 重跑本文件会清空，等于刷新后还给一次机会）
      host.dataset.ico = '';
      flowIconInto(host, t, cls);
    });
    host.appendChild(im);
  } else {
    host.textContent = (t && t.icon) || '';
  }
}
// 节点类型表（用户 2026-09-20 起一个一个加，2026-09-21 到 **15 种 / 四类**）。
// 每类几个关键字段，别的代码全靠它们分叉：
//   cat：  四分类之一（见上面的 FLOW_CATS）——只写这一个字段，界面上的四处分类呈现就自动跟上；
//   sides：这个节点的接线口开在哪几面（'lr' 左右 / 'tb' 上下 / 'lrtb' 四面）——
//          本批按"三条铁律"统一了：**内容类 'lrtb'**（左进右出=时间线、下口接方式、上口接依据）、
//          **工具/方式类 'tb'**（在下往上产出）、看板保持 'tb'（只跟下面的工作台连）。
//          ⚠ 工作台原来是四面（老用户要求"上下左右都要有连接"），本批按新铁律收成上下两面 —— 见 §五 追加那条。
//   kind： 双击这个节点会发生什么 ——
//          'file' 真实文件（摊到预览面板里改）／'url' 本机网页（摊到预览面板里操作）／
//          'app'  本机软件（直接打开，不做预览，只当流程里的一环）／
//          'webai' 顶栏那排图标背后的**免费网页版 AI 浮动窗口**（同一个登录态，不花 API token）／
//          'preset' 固定流程预设（没有文件，双击把它的步骤摊到预览面板：文字说明或一张静态小流程图）；
//   字段声明（弹框里长哪几栏、卡片副行印什么，全由类型表声明，加类型不用碰弹框代码）：
//     texts   = [{ key, label, rows, hint, value }]  多行文本；`value` = 建节点时的预设值（工具类的 duty 用它）
//     pick    = { key, label, from }                 下拉，选项**现算**（video 的 method = 所有工具节点的名字）
//     selects = [{ key, label, options, value }]     固定选项下拉（段落 / 用途 / 预览形式）；options 可以是
//                                                    '字符串' 或 { v, t }（值 + 给人看的字）
//     nums    = [{ key, label, hint }]               数字输入（起止秒；允许只填一个）
//     tpl     = { label, list:[{ name, steps, prompt }] }  内置模板下拉（选中就把 steps/prompt 填进去，之后还能手改）
//     subKeys = ['seg','secs', …]                    卡片副行印哪几个字段（'secs'/'stepCount' 是现算的复合值）
//     thumb   = 'image' | 'video'                    卡片上放真缩略图（图片=静态解码；视频=抽第一帧，有数量闸门）
// 工具节点都带"默认目标"（path 字段）：建出来就能双击用，想改再右键编辑。
//   控制台/工作台 = 本机地址；剪映/OBS = 桌面快捷方式（.lnk 走 ShellExecute，等于双击图标，
//   比直接写 exe 稳：工作目录/启动参数都按快捷方式里的来）。
// 「素材性质」两个模式值（2026-09-23 第七轮）：存盘的就是这段中文，别改字 —— 卡片副行 / 状态点 / 弹框都认它。
var FLOW_MODE_REF = '已有素材 · 参考';
var FLOW_MODE_GEN = '待生成 → 存到文件夹';
// ★「格式」下拉（2026-09-26 用户点名："所有内容节点都要有格式选择，文案默认是 md 格式，视频默认是可以录透明底流程图的格式"）★
//   格式值 → 文件扩展名：选了格式 ⇒「生成的文件名」自动补的后缀就按它（卡片副行 / 状态点会把全名写出来）。
var FLOW_FMT_EXT = { md: 'md', txt: 'txt', png: 'png', jpg: 'jpg', webp: 'webp', mp3: 'mp3', wav: 'wav', m4a: 'm4a', prores4444: 'mov', mp4: 'mp4' };
// 这个节点"生成出来会是什么后缀"：节点上选了 format 就用它；没选（老图）用类型的默认格式；再兜底类型的第一种扩展名。
function flowFmtExt(n, t) {
  var f = String((n && n.format) || '').trim();
  if (FLOW_FMT_EXT[f]) return FLOW_FMT_EXT[f];
  var fs = ((t && t.selects) || []).filter(function (x) { return x.key === 'format'; })[0];
  var dv = fs && fs.value != null ? String(fs.value) : '';
  if (FLOW_FMT_EXT[dv]) return FLOW_FMT_EXT[dv];
  return String(((t && t.exts) || [])[0] || '').replace(/^\./, '');
}
// 描述现在可以是**大文本框**（多行，2026-09-26）⇒ 卡片第二行 / Markdown 这些"一行"的地方要压成一行再显示。
function flowOneLine(s) { return String(s == null ? '' : s).replace(/[\s\u3000]+/g, ' ').trim(); }
// ★2026-09-26★ 「待生成」节点的**目标完整路径** = 存到文件夹 + 生成的文件名（按所选格式补后缀）。
//   文件名里自己带了扩展名就不重复补。返回 '' = 还没填全（这时候没什么可查的）。
//   用途：完成指示灯（见 flow 里的 checkGenDone）靠它去 stat"文件到底出来没有"。
// ★2026-09-27 用户定★ 项目文件夹继承（**写实**，不是只在内部派生）：
//   用户原话「填写项目文件夹之后，其他节点需要生成路径文件的**自动为项目文件夹**；也可以手动修改单个节点的文件夹路径」。
//   ⇒ 给「项目文件夹」填一次（或改一次）路径，就把这个路径**写进每个产物节点的「存到文件夹」字段本身**（卡片/编辑弹框里都看得见）；
//     某个节点的 dir 被手动改成**别的**路径 ⇒ 它是"自己的值"，以后项目文件夹再变也不动它。
//   为什么还要 flowDirOf：老图/手动清空的节点仍可能留空 ⇒ 内部派生兜底，保证"目标完整路径"永远算得对（见 flowGenFull）。
var FLOW_PROJ_DIR = '';                              // = 上一次同步过的项目文件夹路径（由 flowSyncProjDir 维护）
function flowProjDir() { return String(FLOW_PROJ_DIR || '').trim().replace(/[\\/]+$/, ''); }
function flowDirOf(n) {
  var d = String((n && n.dir) || '').trim().replace(/[\\/]+$/, '');
  return d || flowProjDir();
}
// 把「项目文件夹」写进各产物节点（返回 true = 真的改动了东西，调用方负责存盘）
function flowSyncProjDir(nodes, folderNode) {
  var nd = String((folderNode && folderNode.path) || '').trim().replace(/[\\/]+$/, '');
  var old = String(FLOW_PROJ_DIR || '').trim().replace(/[\\/]+$/, '');
  var changed = false;
  (nodes || []).forEach(function (n) {
    if (!n || n.dir === undefined) return;                       // 非产物节点（工具/方式/文件夹本身）不管
    var cur = String(n.dir || '').trim().replace(/[\\/]+$/, '');
    if (cur === '' && nd) { n.dir = nd; changed = true; return; } // 留空的 ⇒ 写实成项目文件夹
    if (old && cur === old && cur !== nd) { n.dir = nd; changed = true; }   // 上次跟着项目文件夹的 ⇒ 跟着变（手动改过的不动）
  });
  FLOW_PROJ_DIR = nd;
  return changed;
}
function flowGenFull(n) {
  var dir = flowDirOf(n);
  var f = String((n && n.fname) || '').trim();
  if (!dir || !f) return '';
  var ext = flowFmtExt(n, flowType(n.type));
  if (ext && !new RegExp('\\.' + ext + '$', 'i').test(f)) f += '.' + ext;
  return dir + '\\' + f;
}
// ★2026-09-27 用户定★ 内置模板：「物理科普短视频」（画布工具栏那颗「▤ 物理科普短视频」按钮就用它）。
//   只含**最初的任务流**：项目文件夹 + ①文案/②现象/③原理/④成片 + 各自的工具节点 + 固定做法（m2）。
//   现象段 1/2/3 那种"按文案分出来的段"是后面才加的，**不进模板**（用户原话：只保留一开始的任务流）。
//   路径一律留空 ⇒ 用户只要给「项目文件夹」填一次，其余节点靠 flowDirOf() 自动派生；
//   想单独改某个节点，就在那个节点里填「存到文件夹」（填了就以它为准 = 手动覆盖，见 flowGenFull 注释）。
//   注意：这份数据是从现役画布**导出**的，改模板请改这里（点一次 ⟳ 生效，不用重启 GUI）。
//   ★2026-09-27 布局（用户定）★ 第 1 行主流程横向（项目文件夹 → ①文案 → ②现象 → ③原理 → ④成片）、
//   第 2 行四个工具各自对在它服务的节点下方、第 3 行固定做法（m2）+ 方式节点（m1）、
//   右侧一列三个封面（同一 x、y 递增）。**改坐标只改 <临时目录> 的 LAYOUT 表**，
//   别手改这里（下一次跑生成器会把这一段整块覆盖）。
// ★2026-09-27 用户定★ 内置模板：「物理科普短视频」（画布工具栏那颗「▤ 物理科普短视频」按钮就用它）。
//   只含**最初的任务流**：项目文件夹 + ①文案/②现象/③原理/④成片 + 各自的工具节点 + 固定做法（m2）。
//   ★2026-09-30 用户定★ 现象片段**按小段各一个节点**（n2a/n2b/n2c…）+ **具体物体先出参考图**（m3）都已经进模板；
//   段表里有几段就摆几个（加 ②-4 照 LAYOUT 那行加、步距照 COL）。
//   路径一律留空 ⇒ 用户只要给「项目文件夹」填一次，其余节点靠 flowDirOf() 自动派生；
//   想单独改某个节点，就在那个节点里填「存到文件夹」（填了就以它为准 = 手动覆盖，见 flowGenFull 注释）。
//   注意：这份数据是从现役画布**导出**的，改模板请改这里（点一次 ⟳ 生效，不用重启 GUI）。
//   ★2026-09-27 布局（用户定）★ 第 1 行主流程横向（项目文件夹 → ①文案 → ②现象 → ③原理 → ④成片）、
//   第 2 行四个工具各自对在它服务的节点下方、第 3 行固定做法（m2）+ 方式节点（m1）、
//   右侧一列三个封面（同一 x、y 递增）。**改坐标只改 <临时目录> 的 LAYOUT 表**，
//   别手改这里（下一次跑生成器会把这一段整块覆盖）。
// ★2026-09-27 用户定★ 内置模板：「物理科普短视频」（画布工具栏那颗「▤ 物理科普短视频」按钮就用它）。
//   只含**最初的任务流**：项目文件夹 + ①文案/②现象/③原理/④成片 + 各自的工具节点 + 固定做法（m2）。
//   ★2026-09-30 用户定★ 现象片段**按小段各一个节点**（n2a/n2b/n2c…）+ **具体物体先出参考图**（m3）都已经进模板；
//   段表里有几段就摆几个（加 ②-4 照 LAYOUT 那行加、步距照 COL）。
//   路径一律留空 ⇒ 用户只要给「项目文件夹」填一次，其余节点靠 flowDirOf() 自动派生；
//   想单独改某个节点，就在那个节点里填「存到文件夹」（填了就以它为准 = 手动覆盖，见 flowGenFull 注释）。
//   注意：这份数据是从现役画布**导出**的，改模板请改这里（点一次 ⟳ 生效，不用重启 GUI）。
//   ★2026-09-27 布局（用户定）★ 第 1 行主流程横向（项目文件夹 → ①文案 → ②现象 → ③原理 → ④成片）、
//   第 2 行四个工具各自对在它服务的节点下方、第 3 行固定做法（m2）+ 方式节点（m1）、
//   右侧一列三个封面（同一 x、y 递增）。**改坐标只改 <临时目录> 的 LAYOUT 表**，
//   别手改这里（下一次跑生成器会把这一段整块覆盖）。
// ★2026-09-27 用户定★ 内置模板：「物理科普短视频」（画布工具栏那颗「▤ 物理科普短视频」按钮就用它）。
//   只含**最初的任务流**：项目文件夹 + ①文案/②现象/③原理/④成片 + 各自的工具节点 + 固定做法（m2）。
//   ★2026-09-30 用户定★ 现象片段**按小段各一个节点**（n2a/n2b/n2c…）+ **具体物体先出参考图**（m3）都已经进模板；
//   段表里有几段就摆几个（加 ②-4 照 LAYOUT 那行加、步距照 COL）。
//   路径一律留空 ⇒ 用户只要给「项目文件夹」填一次，其余节点靠 flowDirOf() 自动派生；
//   想单独改某个节点，就在那个节点里填「存到文件夹」（填了就以它为准 = 手动覆盖，见 flowGenFull 注释）。
//   注意：这份数据是从现役画布**导出**的，改模板请改这里（点一次 ⟳ 生效，不用重启 GUI）。
//   ★2026-09-27 布局（用户定）★ 第 1 行主流程横向（项目文件夹 → ①文案 → ②现象 → ③原理 → ④成片）、
//   第 2 行四个工具各自对在它服务的节点下方、第 3 行固定做法（m2）+ 方式节点（m1）、
//   右侧一列三个封面（同一 x、y 递增）。**改坐标只改 <临时目录> 的 LAYOUT 表**，
//   别手改这里（下一次跑生成器会把这一段整块覆盖）。
// ★2026-09-27 用户定★ 内置模板：「物理科普短视频」（画布工具栏那颗「▤ 物理科普短视频」按钮就用它）。
//   只含**最初的任务流**：项目文件夹 + ①文案/②现象/③原理/④成片 + 各自的工具节点 + 固定做法（m2）。
//   ★2026-09-30 用户定★ 现象片段**按小段各一个节点**（n2a/n2b/n2c…）+ **具体物体先出参考图**（m3）都已经进模板；
//   段表里有几段就摆几个（加 ②-4 照 LAYOUT 那行加、步距照 COL）。
//   路径一律留空 ⇒ 用户只要给「项目文件夹」填一次，其余节点靠 flowDirOf() 自动派生；
//   想单独改某个节点，就在那个节点里填「存到文件夹」（填了就以它为准 = 手动覆盖，见 flowGenFull 注释）。
//   注意：这份数据是从现役画布**导出**的，改模板请改这里（点一次 ⟳ 生效，不用重启 GUI）。
//   ★2026-09-27 布局（用户定）★ 第 1 行主流程横向（项目文件夹 → ①文案 → ②现象 → ③原理 → ④成片）、
//   第 2 行四个工具各自对在它服务的节点下方、第 3 行固定做法（m2）+ 方式节点（m1）、
//   右侧一列三个封面（同一 x、y 递增）。**改坐标只改 <临时目录> 的 LAYOUT 表**，
//   别手改这里（下一次跑生成器会把这一段整块覆盖）。
// ★2026-09-27 用户定★ 内置模板：「物理科普短视频」（画布工具栏那颗「▤ 物理科普短视频」按钮就用它）。
//   只含**最初的任务流**：项目文件夹 + ①文案/②现象/③原理/④成片 + 各自的工具节点 + 固定做法（m2）。
//   ★2026-09-30 用户定★ 现象片段**按小段各一个节点**（n2a/n2b/n2c…）+ **具体物体先出参考图**（m3）都已经进模板；
//   段表里有几段就摆几个（加 ②-4 照 LAYOUT 那行加、步距照 COL）。
//   路径一律留空 ⇒ 用户只要给「项目文件夹」填一次，其余节点靠 flowDirOf() 自动派生；
//   想单独改某个节点，就在那个节点里填「存到文件夹」（填了就以它为准 = 手动覆盖，见 flowGenFull 注释）。
//   注意：这份数据是从现役画布**导出**的，改模板请改这里（点一次 ⟳ 生效，不用重启 GUI）。
//   ★2026-09-27 布局（用户定）★ 第 1 行主流程横向（项目文件夹 → ①文案 → ②现象 → ③原理 → ④成片）、
//   第 2 行四个工具各自对在它服务的节点下方、第 3 行固定做法（m2）+ 方式节点（m1）、
//   右侧一列三个封面（同一 x、y 递增）。**改坐标只改 <临时目录> 的 LAYOUT 表**，
//   别手改这里（下一次跑生成器会把这一段整块覆盖）。
// ★2026-09-27 用户定★ 内置模板：「物理科普短视频」（画布工具栏那颗「▤ 物理科普短视频」按钮就用它）。
//   只含**最初的任务流**：项目文件夹 + ①文案/②现象/③原理/④成片 + 各自的工具节点 + 固定做法（m2）。
//   ★2026-09-30 用户定★ 现象片段**按小段各一个节点**（n2a/n2b/n2c…）+ **具体物体先出参考图**（m3）都已经进模板；
//   段表里有几段就摆几个（加 ②-4 照 LAYOUT 那行加、步距照 COL）。
//   路径一律留空 ⇒ 用户只要给「项目文件夹」填一次，其余节点靠 flowDirOf() 自动派生；
//   想单独改某个节点，就在那个节点里填「存到文件夹」（填了就以它为准 = 手动覆盖，见 flowGenFull 注释）。
//   注意：这份数据是从现役画布**导出**的，改模板请改这里（点一次 ⟳ 生效，不用重启 GUI）。
//   ★2026-09-27 布局（用户定）★ 第 1 行主流程横向（项目文件夹 → ①文案 → ②现象 → ③原理 → ④成片）、
//   第 2 行四个工具各自对在它服务的节点下方、第 3 行固定做法（m2）+ 方式节点（m1）、
//   右侧一列三个封面（同一 x、y 递增）。**改坐标只改 <临时目录> 的 LAYOUT 表**，
//   别手改这里（下一次跑生成器会把这一段整块覆盖）。
var FLOW_TPL_PHYSICS = {
  name: '空白画布',
  hint: '自己拖节点：想法 → 素材 → 草稿 → 产出 → 复盘',
  nodes: [],
  edges: []
};;
var FLOW_TPL_CODEVIDEO = {
  name: "代码视频",
  hint: "代码生成的短片：画面+音效本地跑（0 元 API），字幕与 BGM 交给剪映；跑哪一步哪个节点亮灯",
  nodes: [
    {"path":"","desc":"这部片子的全部产物：src / 渲染 / 声音 / 成片 / 封面 / 素材 / 记录。**双击在预览面板摊开**。⚠ 只填这一次 —— 其余节点「存到文件夹」留空就自动跟随这里。★ 根目录 `<视频工作流> 只放两样：`脚本\\`（流水线脚本，所有片子共用）与 `模板\\`（新片骨架）；**一部片子一个日期文件夹**。","id":"d1","type":"folder","name":"项目文件夹 · <项目>","x":20,"y":16},
    {"path":"","desc":"要什么样的文案：**真实、合情合理、不吹**；每句 ≤14 字（口播节奏）；**每句结尾不留标点**。写完把每句的秒数也定下来 —— 它就是②时间轴里 lines 的来源（台词合计必须等于镜头时长）。","id":"n1","type":"text","name":"① 文案 · 台词表","mode":"待生成 → 存到文件夹","format":"md","dir":"","fname":"文案","x":256,"y":16},
    {"path":"","desc":"**全片唯一真相**（JSON）：<N> 镜 · <秒>s · 镜头 t0/t1/tscale · 台词秒数 · 字幕 subs · 音效对位 sfx · 幕刻度 chapters。画面读它出帧、混音读它摆音效、字幕读它出 SRT/剪映字幕轨。**交付开关**：`meta.audio.bgm=false` 不要 BGM、`meta.audio.vo=false` 不要旁白、`meta.noSubs=true` 不烧字幕（字幕交剪映）。⚠ 台词秒数之和必须等于镜头时长（build.mjs 自检）。","id":"n2","type":"text","name":"② 时间轴 · 唯一真相","mode":"待生成 → 存到文件夹","format":"txt","dir":"","fname":"时间轴","x":492,"y":16},
    {"path":"","desc":"","id":"n3","type":"html","name":"③ 分镜代码 · <N> 镜","mode":"待生成 → 存到文件夹","format":"html","dir":"","fname":"大片","purpose":"单文件 HTML：把整条片子写成确定性页面，供无头 Edge 逐帧渲染（不录屏、可重渲、可分段）。骨架直接拷 `模板\\src\\`。","prompt":"硬要求：① `window.__DURATION_MS` + `window.__frame(tMs)`，同一个 t 必须渲染同一帧（禁 Date.now / 随机）；② `?noauto=1` 时不要自己跑 rAF；③ 坐标一律用 S.W/S.H 比例（草稿能降到 960×540 跑）；④ 底部 12% 留字幕安全区；⑤ 后处理只在半分辨率做（泛光/分级/暗角/颗粒/色散烘进\"大气层\"）。镜头 = 一个函数 `shotNN(ctx, S, PX)`，build 全量内联。","x":728,"y":16},
    {"path":"","desc":"","id":"n4","type":"video","name":"④ 出帧渲染 · N 段并行","mode":"待生成 → 存到文件夹","format":"mp4","seg":"自定义","t0":"0","t1":"<秒>","dir":"","fname":"J1","plot":"一条命令：`node 脚本\\render.mjs --proj <项目> --n 8 --detach`（按时长自动切片、各自独立 EDGE_PROFILE + 端口、脱离父进程所以会话重启也不丢）。★必须 `--jpg 95`★：4K 实测 PNG 2089ms/帧 vs JPEG 204ms/帧，而画面本身只要 193ms —— **编码器才是瓶颈**。⚠ 拼接前逐段 ffprobe 过闸门（没有 moov = 还没写完，拼了会得到\"能播、时长对、内容少一截\"的假成片）；⚠ **改完 src\\ 一定先 build 再出帧**，否则拿着旧 HTML 白渲一整轮。","x":964,"y":16},
    {"path":"","desc":"","id":"n5","type":"video","name":"⑤ 成片 · 画面 + 音效","mode":"待生成 → 存到文件夹","format":"mp4","seg":"自定义","t0":"0","t1":"<秒>","dir":"","fname":"<片名>-4K60","plot":"`node 脚本\\finish.mjs --proj <项目>`：闸门 → 拼接（-c copy）→（看 `meta.noSubs`，默认**不烧字幕**）合混音母版 → H.264 CRF19 + AAC + faststart。规格：3840×2160 · 60fps · 16:9 · <秒>s。**交付形态**：只要**画面 + 音效**；字幕与 BGM 都由剪映做。","x":1200,"y":16},
    {"path":"","desc":"","id":"n6","type":"video","name":"⑥ 剪映草稿","mode":"待生成 → 存到文件夹","format":"mp4","dir":"","fname":"剪映草稿","plot":"`node 脚本\\剪映草稿.mjs --proj <项目> [--go]`：把成片塞进主画面轨 + 按时间轴 subs 铺一条**字幕轨**（新青年体 / 字号 9 / `transform_y=-0.75` 即界面 y-900 / 默认描边），**不带 BGM 轨、不带配音轨**。铁律：先 dry_run 看清单（`成片\\_剪映清单.json`），确认无误再加 `--go`；发布后在剪映里刷新或重开才看得到草稿。","x":1436,"y":16},
    {"path":"","desc":"`node 脚本\\covers.mjs --proj <项目>`：16:9（2560×1440）/ 4:3（2304×1728）/ 3:4（1728×2304），标题《<片名>》+ 署名。★底图必须从**无字幕母版**（`渲染\\合并.mp4`）抽帧★ —— 从成片抽会把画面里的字带进封面。","id":"n7","type":"image","name":"⑦ 封面 · 三比例","mode":"待生成 → 存到文件夹","format":"png","use":"封面","dir":"","fname":"封面-16-9-成品","x":1672,"y":16},
    {"path":"","desc":"","id":"m1","type":"preset","name":"代码视频配方（一条命令链）","steps":"① node 脚本\\新建短片.mjs <项目名>     从 模板\\ 生成骨架 + 标准目录 + 时间轴\n② 改两个地方：<项目>\\时间轴.json 与 <项目>\\src\\（每镜一个 shotNN）\n③ node 脚本\\build.mjs --proj <项目>      自检 + 内联成 渲染\\大片.html\n④ node 脚本\\bench.mjs <html> <秒> 6 3840 2160   先量成本\n⑤ node 脚本\\sfx.mjs --proj <项目>        26 条程序化音效\n⑥ node 脚本\\mix.mjs --proj <项目>        混音母版 + 成片\\字幕.srt\n⑦ node 脚本\\render.mjs --proj <项目> --n 8 --detach   出帧（一条命令）\n⑧ node 脚本\\finish.mjs --proj <项目>     闸门 → 拼接 → 合音\n⑨ node 脚本\\剪映草稿.mjs --proj <项目> --go   出剪映草稿（字幕轨铺好）\n⑩ node 脚本\\covers.mjs --proj <项目>     三比例封面","prompt":"「代码视频」这条流水线的固定配方：**画面与音效由代码/本机生成，0 元 API；字幕与 BGM 交给剪映**。三条纪律：① 出帧必须 JPEG；② 后处理只在半分辨率；③ 时间轴是唯一真相（画面/声音/字幕三处都读它）。只重渲受影响的镜头（`--t0`）；**跑哪一步，画布上那个节点就会呼吸亮灯**。","x":20,"y":448},
    {"path":"","desc":"","id":"t1","type":"webai-deepseek","name":"网页版 AI（选题/文案 · 可选）","duty":"可选：把选题、文案初稿外包给免费网页版 AI（豆包/通义/DeepSeek/智谱/Kimi，0 元 API）。用户要求\"全由会话把关\"时就不用它 —— 线路留在图上是给以后的片子用的。","x":256,"y":232},
    {"path":"","desc":"`node 脚本\\sfx.mjs --proj <项目>`：正弦/噪声/包络现场合成（打字·心跳·whoosh·riser·impact·glitch·修复铃·数据扫频·机械嗡鸣·风扇…），**零采样零版权**。","id":"a1","type":"audio","name":"音效 · 26 条（全程序化）","mode":"待生成 → 存到文件夹","format":"wav","use":"音效","dir":"","fname":"sfx","x":20,"y":664},
    {"path":"","desc":"`node 脚本\\mix.mjs --proj <项目>`：按时间轴把音效逐条摆位（cue 是\"镜头内部毫秒\" ⇒ 要除以 tscale）+ 空间混响 + loudnorm 到 -14 LUFS。看时间轴开关：`bgm=false` 不做 BGM、`vo=false` 不做旁白 ⇒ **只出画面 + 音效**；同时另存 `成片\\字幕.srt` 给剪映导入。⚠ 配乐短于成片会 undefined→NaN 把整条母版变静音。","id":"a2","type":"audio","name":"混音母版（对位 + 混响）","mode":"待生成 → 存到文件夹","format":"wav","use":"音效","dir":"","fname":"混音母版","x":256,"y":664},
    {"path":"","desc":"**这一条不在这里生成** —— 按用户规矩：BGM 在剪映里**另起一条、用现成素材**（不自己合成），按内容挑。节点留在图上是让流程完整可见。","id":"a3","type":"audio","name":"BGM（剪映里加）","mode":"","format":"mp3","use":"BGM","dir":"","fname":"BGM","x":492,"y":664},
    {"path":"","desc":"**这一条也不在这里生成** —— 在剪映里用「朗读」生成（音色：真人新闻主播）。MCP 与 pyJianYingDraft 都没有 TTS 能力，这一步必须在剪映里点一次。","id":"a4","type":"audio","name":"配音（剪映朗读）","mode":"","format":"mp3","use":"配音","dir":"","fname":"配音","x":728,"y":664},
    {"path":"","desc":"由 ⑥ 剪映草稿脚本按时间轴 `subs` 铺成剪映的**字幕轨**（可改、可删、可重排）：新青年体 / 字号 9 / x0 y-0.75（＝界面 y-900）/ 默认描边。另有一份 `成片\\字幕.srt` 可直接导入剪映。**每句结尾不留标点**（生成时已 trimEnd）。","id":"s1","type":"text","name":"字幕（剪映字幕轨）","mode":"待生成 → 存到文件夹","format":"txt","dir":"","fname":"字幕","x":964,"y":664}
  ],
  edges: [
    {"id":"e1","from":"n1","to":"n2","kind":"seq"},
    {"id":"e2","from":"n2","to":"n3","kind":"seq"},
    {"id":"e3","from":"n3","to":"n4","kind":"seq"},
    {"id":"e4","from":"n4","to":"n5","kind":"seq"},
    {"id":"e5","from":"n5","to":"n6","kind":"seq"},
    {"id":"e6","from":"n5","to":"n7","kind":"seq"},
    {"id":"e7","from":"m1","to":"n2","kind":"how"},
    {"id":"e8","from":"m1","to":"n3","kind":"how"},
    {"id":"e9","from":"m1","to":"n4","kind":"how"},
    {"id":"e10","from":"m1","to":"n5","kind":"how"},
    {"id":"e11","from":"m1","to":"n6","kind":"how"},
    {"id":"e12","from":"m1","to":"n7","kind":"how"},
    {"id":"e13","from":"t1","to":"n1","kind":"how"},
    {"id":"e14","from":"a1","to":"a2","kind":"seq"},
    {"id":"e15","from":"a2","to":"n5","kind":"dep"},
    {"id":"e16","from":"a3","to":"n6","kind":"dep"},
    {"id":"e17","from":"a4","to":"n6","kind":"dep"},
    {"id":"e18","from":"s1","to":"n6","kind":"dep"},
    {"id":"e19","from":"d1","to":"n1","kind":"dep"},
    {"id":"e20","from":"d1","to":"n2","kind":"dep"},
    {"id":"e21","from":"d1","to":"n5","kind":"dep"},
    {"id":"e22","from":"d1","to":"n6","kind":"dep"}
  ]
};
var FLOW_TYPES = [
  {
  },

  {
    id: 'text', name: '文案', icon: '✎', color: '#4f8cff', cat: 'content',
    kind: 'file', sides: 'lrtb',
    exts: ['.md', '.txt', '.srt', '.csv'],
    newName: '文案',
    pathLabel: '路径', pathHint: '<视频工作流>',
    // ★描述就是"要求"那一栏（2026-09-26 用户点名："文案节点的描述窗口大一点，这个描述就是需要什么样的文案，我填写要求，比如 500 字的啥啥啥"）★
    //   ⇒ 内容节点的「描述」改成**大文本框**（`descRows` / `descHint`）：写"要 500 字、讲什么、什么口吻"正合适。
    descRows: 5,
    descHint: '需要什么样的文案？例：500 字，讲我为什么开始做视频工作流，口语化，结尾留个钩子',
    // ★素材性质 + 生成文件名 + 存到文件夹（2026-09-23 用户拍板 + 第十一轮修正）：
    //   mode 是第一栏（老图没有 ⇒ 当空串 ⇒ 卡片零变化）；「生成的文件名 + 存到文件夹」只在 mode=待生成时显示
    //   （第十一轮用户原话"待生成也要有个选择文件夹，参考素材是选择具体文件"⇒ 待生成 = fname+dir，
    //   参考素材 = 路径（选具体文件），两边互不显示）。
    // ★格式（2026-09-26 用户点名："所有内容节点都要有格式选择，文案默认是 md 格式"）★
    //   ⇒ 文案默认 md，也可以 txt（选中的格式决定「生成的文件名」自动补什么后缀）。
    selects: [{ key: 'mode', label: '素材性质', options: ['', FLOW_MODE_REF, FLOW_MODE_GEN] },
      { key: 'format', label: '格式', options: ['md', 'txt'], value: 'md' }],
    dirs: [
      { key: 'fname', label: '生成的文件名', hint: '例：小猫成片（不带扩展名，自动按所选「格式」补后缀）' },
      { key: 'dir', label: '存到文件夹', hint: '例：<视频工作流> 📁 选）' }
    ],
    subKeys: ['genDir'],
    note: '路径写真实文件（.md 为主，也可以 .txt）：填好后双击这个节点，内容就摊在预览面板里改、直接存盘。'
      + '口开在四面：右出主线、左入主线、下口接方式、上口接依据。',
    tip: '一个 .md / .txt 文件：双击在预览面板里摊开并直接改'
  },
  {
    id: 'video', name: '视频', icon: '🎬', color: '#ff7ab6', cat: 'content',
    kind: 'file', sides: 'lrtb',
    exts: ['.mp4', '.mov', '.mkv', '.webm', '.avi'],
    newName: '视频',
    pathLabel: '路径', pathHint: '<视频工作流>',
    // ★「用什么方式生成」不再是一栏（2026-09-26 用户点名改）★
    //   用户原话：「内容节点的视频节点为啥点击编辑会有'用什么方式生成'？那个是靠连线得到的」。
    //   ⇒ 方式**只认连线**：把工具节点用方式线（how）连到这一段上，卡片和导出就显示「→ 用 <工具>」。
    //   原来那个 method 下拉是**同一件事说两遍**（既选了工具 A、线又连到工具 B 时该算谁？）—— 已删。
    //   老图里存着的 method 字段不再被读、也不再被写（**不主动清**，免得动用户的数据）。
    //   段落 + 起止秒 = 这一段在成片里的位置（"顺序不靠眼睛数位置"：卡片角标 + 导出里的 ①②③ 都由它定）。
    // ★视频节点不要那个一行的「描述」（2026-09-26 用户点名："视频节点也是一样，只需要描述，描述窗口大一点
    //   然后标注一下情节提示词" ⇒ 用户选了"只留一个大框，标签就叫「情节 / 提示词」"）★
    //   ⇒ `noDesc: true`：编辑框里不再出现「描述」那一行（**字段本身还在**，卡片第二行仍用它的值，值不丢）。
    noDesc: true,
    //   「情节 / 提示词」就是那个唯一的**大框**（rows 4 → 7）：写具体情节提示词用。
    texts: [{ key: 'plot', label: '情节 / 提示词', rows: 7, hint: '这一段具体怎么拍/生成什么（例：冰块掉进玻璃杯后浮起来，特写，浅色台面，明亮自然光）。⚠ 四条纪律：① AI 画面里**不许有自带字幕/文字**（字幕一律剪映后期加）② 只要画面，**不要 BGM**（音效可以）③ **不许出现真人**（不要真人的手/真人脸/真实人物，需要人、手时用**动漫（二次元）形象**）④ **风格按内容定**：抽象概念（光/声/电/磁/波）走**科技感/特效感**，具体实物（冰块/水/沉浮）走**真实感/物理感**' },
      // ★2026-09-26★ 用户点名："每有一个视频片段就要有这个节点，这个节点下面对应相应的 AI 提示词文案
      //   以及对应的文案（也就是字幕和配音 —— 剪映操作，AI 画面里不能有自带字幕）" ⇒ 视频节点多这一栏：
      //   它就是该段的字幕与配音文本（剪映照它上字幕、配 TTS）；一行一段、和口播稿逐句对上。
      { key: 'line', label: '本段口播 / 字幕', rows: 3, hint: '这一段对应的解说词（剪映照它上字幕 + TTS 配音；画面提示词里要写明"不要任何文字/字幕"）' }],
    selects: [{ key: 'mode', label: '素材性质', options: ['', FLOW_MODE_REF, FLOW_MODE_GEN] },
      { key: 'seg', label: '段落', options: ['', '开头', '前半段', '后半段', '结尾', '自定义'] },
      // ★格式（2026-09-26 用户点名：所有内容节点都要有格式选择，视频默认=能录透明底流程图的格式）★
      //   prores4444 = MOV · ProRes 4444（带 alpha 的透明底，透明流程图流水线就是它，见技能 transparent-flow-video）；
      //   mp4 = 普通成片（不透明）。默认 prores4444。
      { key: 'format', label: '格式', options: [{ v: 'prores4444', t: 'MOV · ProRes 4444（透明底流程图）' }, { v: 'mp4', t: 'MP4（普通成片）' }], value: 'prores4444' }],
    dirs: [
      { key: 'fname', label: '生成的文件名', hint: '例：小猫成片（不带扩展名，自动按所选「格式」补后缀）' },
      { key: 'dir', label: '存到文件夹', hint: '例：<视频工作流> 📁 选）' }
    ],
    nums: [{ key: 't0', label: '起始秒', hint: '例：5' }, { key: 't1', label: '结束秒', hint: '例：15' }],
    subKeys: ['seg', 'secs', 'genDir'],
    thumb: 'video',   // ★卡片上抽第一帧当缩略图★（真要解码，所以有数量闸门：FLOW_VIDEO_THUMB_MAX）
    note: '成片文件（.mp4/.mov/.mkv/.webm/.avi）：双击在预览面板里直接放。'
      + '另几栏是给 AI 看的 —— 「段落 + 起止秒」定它在成片时间线上的位置、「情节」说明这一段要什么样；'
      + '**用什么做？把工具节点用「方式线」连到它身上**（卡片上会显示「→ 用 豆包」）。',
    tip: '成片：双击在预览面板里播放；「段落 / 起止秒 / 情节」是给 AI 会话看的；**方式看连线**（谁连到它）'
  },
  {
    id: 'image', name: '图片', icon: '🖼', color: '#2dd4bf', cat: 'content',
    kind: 'file', sides: 'lrtb',
    exts: ['.png', '.jpg', '.jpeg', '.webp', '.gif'],
    newName: '图片',
    pathLabel: '路径', pathHint: '<视频工作流>',
    // ★图片节点（2026-09-26 用户点名："图片节点也有有个参考或者是待生成，然后描述窗口大一点写具体生成的要求，
    //   **不需要备注窗口了**"）★ ⇒ ①「备注」那一栏**删掉**（`texts` 整个去掉、subKeys 里的 `note` 也去掉）；
    //   ②「描述」升级成大文本框（`descRows`）= 写"具体生成的要求"（例：白色背景、一只橘猫、16:9、留出标题区）。
    descRows: 5,
    descHint: '要生成什么样的图？例：16:9 白色背景，一只橘猫趴在键盘上，画面右上角留出标题位置',
    selects: [{ key: 'mode', label: '素材性质', options: ['', FLOW_MODE_REF, FLOW_MODE_GEN] },
      { key: 'use', label: '用途', options: ['', '参考图', '生成结果', '封面'] },
      { key: 'format', label: '格式', options: ['png', 'jpg', 'webp'], value: 'png' }],
    dirs: [
      { key: 'fname', label: '生成的文件名', hint: '例：封面主图（不带扩展名，自动按格式补 .png/.jpg/.webp）' },
      { key: 'dir', label: '存到文件夹', hint: '例：<视频工作流> 📁 选）' }
    ],
    subKeys: ['use', 'genDir'],
    thumb: 'image',   // ★卡片上显示真缩略图★（读不到文件就退回图标，见 updateThumb）
    note: '图片文件（.png/.jpg/.jpeg/.webp/.gif）：双击在预览面板里看大图；卡片上直接显示缩略图。'
      + '「描述」就是**具体生成的要求**（写清要什么样的图）；「用途」那栏是给 AI 看的 —— 这张图是参考图、生成结果还是封面；'
      + '「格式」定生成出来是 .png/.jpg/.webp（待生成时按它补后缀）。',
    tip: '一张图：双击在预览面板里看；卡片上带缩略图；「描述」= 生成要求、「用途」= 参考图/生成结果/封面'
  },
  {
    id: 'audio', name: '音频', icon: '🎙', color: '#f0a35e', cat: 'content',
    kind: 'file', sides: 'lrtb',
    exts: ['.mp3', '.wav', '.m4a', '.flac', '.aac'],
    newName: '音频',
    pathLabel: '路径', pathHint: '<视频工作流>',
    // ★（2026-09-26）内容节点统一：描述 = 大文本框（说清"要什么样的"）+ 格式下拉★
    descRows: 4,
    descHint: '要什么样的音频？例：30 秒轻快电子 BGM，不要鼓点，垫在口播下面',
    selects: [{ key: 'mode', label: '素材性质', options: ['', FLOW_MODE_REF, FLOW_MODE_GEN] },
      { key: 'use', label: '用途', options: ['', '配音', 'BGM', '音效'] },
      { key: 'format', label: '格式', options: ['mp3', 'wav', 'm4a'], value: 'mp3' }],
    dirs: [
      { key: 'fname', label: '生成的文件名', hint: '例：开场BGM（不带扩展名，自动按格式补 .mp3/.wav/.m4a）' },
      { key: 'dir', label: '存到文件夹', hint: '例：<视频工作流> 📁 选）' }
    ],
    texts: [
      { key: 'source', label: '谁念 / 来源', rows: 2, hint: '配音写"我的声音"/"TTS"；BGM/音效写来源（曲名 / 素材站 / 豆包生成）' },
      { key: 'note', label: '备注', rows: 2, hint: '还有啥要交代的（例：垫在 5-15s 那段下面，音量 -12dB）' }
    ],
    subKeys: ['use', 'source', 'genDir'],
    note: '音频文件（.mp3/.wav/.m4a/.flac/.aac）：双击在预览面板里播放、摊开。'
      + '⚠ **字幕不单独建类型**（用户定的：字幕默认归剪映）—— 剪映那个工具节点的「默认干什么」里写清了。',
    tip: '一段音频（配音 / BGM / 音效）：双击在预览面板里播放；字幕不建类型，默认归剪映'
  },
  {
    id: 'html', name: 'HTML', icon: '</>', color: '#c084fc', cat: 'method',
    kind: 'file', sides: 'tb',
    exts: ['.html', '.htm'],
    newName: 'HTML',
    pathLabel: '路径', pathHint: '<视频工作流>',
    // ★2026-09-26 用户点名：方式节点也要「素材性质（已有素材·参考 / 待生成）」+ 待生成时填「生成的文件名 / 存到文件夹」★
    //   为什么：这份 HTML 常常是**要 AI 现做一份**（待生成），而不是手头已有一份（参考）；
    //   用内容节点同一套语义 ⇒ 状态点「◎ 待生成 → 存到 …」、卡片副行、Markdown、📁 选文件夹按钮**全是白拿的**
    //   （那些代码一律按 `mode` / `t.dirs` 泛型走，没有按 `cat` 拦过 —— 加类型只写类型行）。
    selects: [{ key: 'mode', label: '素材性质', options: ['', FLOW_MODE_REF, FLOW_MODE_GEN] }],
    dirs: [
      { key: 'fname', label: '生成的文件名', hint: '例：流程图模板（不带扩展名，自动按类型补）' },
      { key: 'dir', label: '存到文件夹', hint: '例：<视频工作流> 📁 选）' }
    ],
    subKeys: ['genDir'],
    // ★语义（用户 2026-09-21 拍板）★ **HTML 是"怎么做"（方式），不是产出物** ⇒ 本批从内容类挪到方式类。
    //   这个节点连上谁，就是在告诉那个工具/会话：**用这份 HTML、按这段指令去做这件事**。
    // ★图标从 🧩 换成 `</>`★：🧩 撞了顶栏那个「插件」按钮（`renderer\index.html` 里 `#btn-plugins` 就是 🧩），
    //   图上和顶栏两个地方同一个图标、含义还不一样。`</>` 三个字符确实比 emoji 宽（12px 字号下约 21px vs 13px），
    //   但卡片头是 flex 行、标题自带省略号，挤掉的是标题的几个像素，不会溢出也不会换行 ⇒ 就用它（选型见报告）。
    texts: [
      { key: 'purpose', label: '要做什么', rows: 3, hint: '例：用 html 生成背景透明的流程图视频' },
      { key: 'prompt', label: '指令模板', rows: 4, hint: '给会话照做的那段话（复制给 AI 会话，让它按这个做）' }
    ],
    note: '网页文件（.html/.htm）：双击在预览面板里看（HTML 自带「👁 看效果 / ✎ 编辑源码」互切，不用另配）。'
      + '「素材性质」两选：**手头已有一份 = 已有素材 · 参考**（填路径，双击就能预览）；'
      + '**要 AI 现做一份 = 待生成 → 存到文件夹**（填生成的文件名 + 存到文件夹，生成完把路径填上照样双击预览）。'
      + '★HTML 是"方式"不是产出物★：「要做什么 + 指令模板」两栏是给 AI 看的 —— 这个节点连上谁，'
      + '就是在告诉那个工具/会话：用这份 HTML、按这段指令去做这件事。',
    tip: '一份 HTML（方式节点）：双击在预览面板里看效果或改源码；「要做什么 + 指令模板」是给 AI 会话照做的；'
      + '「素材性质」分参考（已有这份）与待生成（要 AI 现做，填文件名 + 文件夹）'
  },
  {
    id: 'preset', name: '固定流程预设', icon: '📋', color: '#a78bfa', cat: 'method',
    kind: 'preset', sides: 'tb',
    newName: '固定流程预设',
    // ★这个节点没有文件、也没有地址★：它的内容就是"一套固定做法"（步骤清单 + 指令模板），
    //   双击 = 把这份做法摊到预览面板（两种形式，见 tpl/preview 两栏）。
    texts: [
      { key: 'steps', label: '步骤清单（一行一步）', rows: 5, hint: '一行一步，例：\nHTML 模板\nEdge 无头逐帧导 α PNG\nffmpeg 合成 ProRes 4444' },
      { key: 'prompt', label: '指令模板', rows: 5, hint: '给会话照做的那段话（导出的 Markdown 里「## 指令」那一节就是它）' }
    ],
    // `ui:true` = 这一栏只是给人挑"怎么看"的，不是做法本身 ⇒ 不进卡片副行、也不进导出的 Markdown
    selects: [{ key: 'preview', label: '预览形式', ui: true, options: [{ v: 'text', t: '文字说明（默认）' }, { v: 'canvas', t: '流程图小图' }], value: 'text' }],
    // 内置模板：选中就把 steps/prompt 填进上面两栏（之后照样能手改）。
    // 为什么写死在这里而不是另存一个文件：模板要跟类型一起 ⟳ 热更，写文件就得引 IPC / 加读写路径，不划算。
    tpl: {
      label: '内置模板', hint: '选一个模板先把步骤和指令填好，再按自己的情况改',
      list: [
        {
          name: '① 透明流程图流水线（对得上技能 transparent-flow-video）',
          steps: '写 HTML 模板（16:9 流程图）\nEdge 无头 + CDP 逐帧导出带 alpha 的 PNG\nffmpeg 合成 ProRes 4444（透明背景）\n同时出一份预览 MP4',
          prompt: '用「透明流程图流水线」做：先写 HTML 版流程图，再用 Edge 无头 + CDP 逐帧导出带 alpha 的 PNG，'
            + '最后用 ffmpeg 合成 ProRes 4444（透明背景），并另出一份预览 MP4。技能：transparent-flow-video。'
        },
        {
          name: '② OBS 录屏成段（网页里的东西录下来当一段）',
          steps: 'DeepSeek 网页版出代码\n生成 HTML\n打开页面\nOBS 录屏\n得到这一段视频\n最后拼接',
          prompt: '这一段用录屏做：先让 DeepSeek 网页版写代码 → 生成 HTML → 打开页面 → 用 OBS 录屏 → 得到这一段视频；'
            + '所有段落最后用剪映拼接、加字幕。'
        }
      ]
    },
    subKeys: ['stepCount'],
    note: '固定流程预设（方式节点）：把"这一套固定做法"存成一个节点 —— 步骤清单 + 指令模板。'
      + '双击就把这份做法摊到预览面板（「预览形式」选文字说明或流程图小图）。'
      + '⚠ 预览那张小图是**只读的示意图**，不是可编辑画布（要改就右键编辑这个节点的步骤）。',
    tip: '一套固定做法（步骤清单 + 指令模板）：双击摊到预览面板看；导出的 Markdown 里「## 指令」就是它'
  },
  {
    id: 'cui-console', name: 'ComfyUI 控制台', icon: '🖥', color: '#e5b355', cat: 'board',
    kind: 'url', sides: 'tb',
    url: 'http://127.0.0.1:8189/', probe: { host: '127.0.0.1', port: 8189 },
    newName: 'ComfyUI 控制台',
    pathLabel: '地址', pathHint: 'http://127.0.0.1:8189/',
    note: '这个是"看状态用"的工具节点：双击在预览面板里打开控制台；口开在上下，一般只跟下面的工作台连。',
    tip: '看控制台状态：双击在预览面板里打开；口开在上下，一般只跟工作台连'
  },
  {
    id: 'cui-desk', name: 'ComfyUI 工作台', icon: '⚙', color: '#34c98f', cat: 'tool',
    kind: 'url', sides: 'tb',
    url: 'http://127.0.0.1:8188/', probe: { host: '127.0.0.1', port: 8188 },
    newName: 'ComfyUI 工作台',
    pathLabel: '地址', pathHint: 'http://127.0.0.1:8188/',
    // 「默认干什么」= 工具类的公共字段 duty（建节点时按这里的 value 预设好，右键编辑能改）。
    //   为什么要有它：会话拿到导出的 Markdown 时，光看"剪映"三个字还得猜这一步拿它干什么；
    //   写清"拼接 + 自动字幕"它就能直接照做（字幕不建类型，就是在这里交代的）。
    texts: [{ key: 'duty', label: '默认干什么', rows: 2, value: '生成（跑工作流出视频片段）', hint: '这一步拿它干什么（会写进导出的 Markdown）' }],
    subKeys: ['duty'],
    note: '干活的主体：双击在预览面板里打开工作台（在预览面板里就能跑工作流）。'
      + '口开在上下两面（在下往上产出 = 方式线）；第三行的点是它的状态 —— 绿点=在跑，红点=没运作。',
    tip: '干活的主体：双击在预览面板里打开工作台；绿点=在跑 / 红点=没运作；口在上下面（往上产出）'
  },
  {
    id: 'jianying', name: '剪映', icon: '✂', color: '#ef5d6d', cat: 'tool',
    kind: 'app', sides: 'tb',
    path: '<桌面>\\剪映专业版.lnk',
    newName: '剪映',
    pathLabel: '程序', pathHint: '<桌面>\\剪映专业版.lnk',
    texts: [{ key: 'duty', label: '默认干什么', rows: 4, value: '拼接（按①的分段表顺序和秒数）+ 字幕 + 配音 + BGM + 导出 4:3\n字幕：新青年体 · 字号 9 · 位置 x0 / y-1200 · 默认描边\nAI 片段一律不带 BGM（可带音效）；BGM 另起一条、按内容挑\n配音：剪映「朗读」（TTS）', hint: '这一步拿它干什么（会写进导出的 Markdown）' }],
    subKeys: ['duty'],
    note: '剪辑软件：双击直接打开剪映（不做预览，只当流程里的一环）。填桌面快捷方式（.lnk）最稳。'
      + '★字幕默认归它：用户定的"字幕不建类型"，所以自动字幕写在这个节点的「默认干什么」里。'
      + '★2026-09-27 用户定的**物理科普短视频默认样式**（就是这个默认值）：字幕新青年体/字号 9/位置 x0,y-1200/默认描边；'
      + 'AI 生成的画面片段一律**不带 BGM**（允许带音效），BGM 单独一条并按内容选；配音走剪映朗读。',
    tip: '剪辑软件：双击直接打开剪映；默认干"拼接 + 字幕（新青年体 9 号 x0 y-1200 描边）+ 配音 + BGM"'
  },
  {
    id: 'obs', name: 'OBS 录屏', icon: '⏺', color: '#8b93a7', cat: 'tool',
    kind: 'app', sides: 'tb',
    path: '<桌面>\\OBS Studio.lnk',
    newName: 'OBS 录屏',
    pathLabel: '程序', pathHint: '<桌面>\\OBS Studio.lnk',
    texts: [{ key: 'duty', label: '默认干什么', rows: 2, value: '录屏（把网页/操作录成一段视频）', hint: '这一步拿它干什么（会写进导出的 Markdown）' }],
    subKeys: ['duty'],
    note: '录屏工具：双击直接打开 OBS（不做预览）。填桌面快捷方式（.lnk）最稳。',
    tip: '录屏工具：双击直接打开 OBS；默认干"把网页/操作录成一段视频"'
  },
  // ---- 5 个「网页版 AI」节点（都属于工具节点 cat:'tool'）----
  // 它们双击 = 打开**顶栏那排图标背后的同一个浮动窗口**（同一个站点、同一份 webview 分区 ⇒ 同一个登录态，
  // 也**不花 API token**）。画布这层只是把入口搬进图里，让人一眼看出"这一步用哪个免费网站做"。
  // ⚠ webaiKey **必须和本文件上面 WEB_AI 表里的 key 一字不差**（那边认 key 不认名字）——
  //   对不上时双击会在画布上直接说"没找到这个站点"，不会静默失败。
  // ⚠ 它们**没有真实文件路径**：不给文件状态点（第三行写"双击打开"），弹框里也没有第三个字段。
  //
  // ★这 5 个用**官网图标**（2026-09-21 用户要求「网页ai的图标用官网图标」）★：
  //   `img` = 图标文件相对 `renderer\` 的路径（`scripts\fetch-webai-icons.mjs` 从各家官网抓的 favicon，
  //   180×180 PNG，和顶栏那排图标**是同一份文件**，别拷贝、别改 `renderer\assets\webai\` 里的文件）；
  //   `icon` 单字**保留当兜底**：图片挂了（文件被挪走/路径写错）时 onerror 退回单字，不会留一个破图标位。
  //   其它类型继续用 emoji 单字：文案 ✎ / 视频 🎬 / 图片 🖼 / 音频 🎙 / 控制台 🖥 / 工作台 ⚙ / 剪映 ✂ / OBS ⏺ /
  //   固定流程预设 📋；**HTML 单独说一句**：本批把它的图标从 🧩 换成 `</>`（见那条里的注释）。
  {
    id: 'webai-doubao', name: '豆包', icon: '豆', img: 'assets/webai/doubao.png', color: '#3b82f6', cat: 'tool',
    kind: 'webai', sides: 'tb', webaiKey: 'doubao',
    newName: '豆包',
    texts: [{ key: 'duty', label: '默认干什么', rows: 2, value: '按站点强项：生图 / 生视频 / 写文案', hint: '这一步拿它干什么（会写进导出的 Markdown）' }],
    subKeys: ['duty'],
    note: '双击打开顶栏那个同款免费网页版窗口（同一个登录态、不花 API token）：豆包擅长生图/生视频/写文案。'
      + '这个节点连到内容节点上，就是在告诉 AI 会话：这一步用豆包做。',
    tip: '免费网页版豆包（顶栏同款窗口，同一个登录态、不花 API token）：双击打开'
  },
  {
    id: 'webai-deepseek', name: 'DeepSeek', icon: '鲸', img: 'assets/webai/deepseek.png', color: '#4d6bfe', cat: 'tool',
    kind: 'webai', sides: 'tb', webaiKey: 'deepseek',
    newName: 'DeepSeek',
    texts: [{ key: 'duty', label: '默认干什么', rows: 2, value: '按站点强项：写代码 / 推理', hint: '这一步拿它干什么（会写进导出的 Markdown）' }],
    subKeys: ['duty'],
    note: '双击打开顶栏那个同款免费网页版窗口（同一个登录态、不花 API token）：写代码/推理用它。'
      + '⚠ 这一站是"点开才加载"（不预热）⇒ **第一次点开会现加载几秒，这是正常的**。',
    tip: '免费网页版 DeepSeek（顶栏同款窗口，同一个登录态、不花 API token）：双击打开；第一次是现加载，慢几秒正常'
  },
  {
    id: 'webai-tongyi', name: '通义千问', icon: '通', img: 'assets/webai/tongyi.png', color: '#7c5cff', cat: 'tool',
    kind: 'webai', sides: 'tb', webaiKey: 'tongyi',
    newName: '通义千问',
    texts: [{ key: 'duty', label: '默认干什么', rows: 2, value: '按站点强项：写代码 / 长文', hint: '这一步拿它干什么（会写进导出的 Markdown）' }],
    subKeys: ['duty'],
    note: '双击打开顶栏那个同款免费网页版窗口（同一个登录态、不花 API token）：长文/代码都能顶。'
      + '这个节点连到内容节点上，就是在告诉 AI 会话：这一步用通义做。',
    tip: '免费网页版通义千问（顶栏同款窗口，同一个登录态、不花 API token）：双击打开'
  },
  {
    id: 'webai-chatglm', name: '智谱清言', icon: '智', img: 'assets/webai/chatglm.png', color: '#2f6fed', cat: 'tool',
    kind: 'webai', sides: 'tb', webaiKey: 'chatglm',
    newName: '智谱清言',
    texts: [{ key: 'duty', label: '默认干什么', rows: 2, value: '按站点强项：代码 / 文档分析', hint: '这一步拿它干什么（会写进导出的 Markdown）' }],
    subKeys: ['duty'],
    note: '双击打开顶栏那个同款免费网页版窗口（同一个登录态、不花 API token）：代码/文档分析用它。'
      + '这个节点连到内容节点上，就是在告诉 AI 会话：这一步用智谱做。',
    tip: '免费网页版智谱清言（顶栏同款窗口，同一个登录态、不花 API token）：双击打开'
  },
  {
    id: 'webai-kimi', name: 'Kimi', icon: 'K', img: 'assets/webai/kimi.png', color: '#c3cad8', cat: 'tool',
    kind: 'webai', sides: 'tb', webaiKey: 'kimi',
    newName: 'Kimi',
    texts: [{ key: 'duty', label: '默认干什么', rows: 2, value: '按站点强项：长文 / 资料整理', hint: '这一步拿它干什么（会写进导出的 Markdown）' }],
    subKeys: ['duty'],
    // Kimi 的品牌色是黑，深色底上看不见 ⇒ 这条用浅石板灰（用户允许"自己挑一个深色底上能看清的"）
    note: '双击打开顶栏那个同款免费网页版窗口（同一个登录态、不花 API token）：长文/资料整理用它。'
      + '这个节点连到内容节点上，就是在告诉 AI 会话：这一步用 Kimi 做。',
    tip: '免费网页版 Kimi（顶栏同款窗口，同一个登录态、不花 API token）：双击打开'
  },
  // ★2026-09-26★ 「项目文件夹」（用户点名：加一个文件夹节点叫项目文件夹、双击打开所在文件夹；
  //   "一般情况下跑一整个工作流都在一个文件夹，方便任务查看以及继续"）。归类 = 位置节点（FLOW_CATS 的 place）。
  //   端口开在**上下**：它不参加主线时序（别跟 seq 混在一起），往下连到产物节点 = "这些东西都在这个文件夹里"。
  {
    id: 'folder', name: '项目文件夹', icon: '📁', color: '#e0b341', cat: 'place',
    kind: 'dir', sides: 'tb',
    newName: '项目文件夹',
    pathLabel: '文件夹路径', pathHint: '<资料库>',
    descRows: 3,
    descHint: '这个文件夹是干什么的？例：本项目全部产物都放这儿（口播稿 / 现象段 / 原理段 / 成片）',
    subKeys: ['desc'],
    note: '**双击 = 在预览面板里摊开这个文件夹**（图片/视频直接带缩略图，双击其中一个就在面板里看/播；'
      + '面板顶部还有「📂 用资源管理器打开」）。一条工作流从素材到成片都放同一个文件夹 ⇒ 下次接着干、查进度都只认这一个地方。'
      + '★**填了它就够了**：所有产物节点的「存到文件夹」会**自动跟随**这个文件夹（`flowSyncProjDir`，渲染时自动写入并存盘）；某个节点想放别处就单独改它的路径，改过的不再跟随。'
      + '口开在上下（不参加主线时序）：往下连到各个产物节点，表示"这些东西都在这个文件夹里"。',
    tip: '一个项目文件夹：双击在预览面板里摊开（里面的图片/视频可直接看/播）；一条工作流的全部产物都放里面'
  }
];
function flowType(id) {
  for (var i = 0; i < FLOW_TYPES.length; i++) if (FLOW_TYPES[i].id === id) return FLOW_TYPES[i];
  return FLOW_TYPES[0];
}
// 这个类开在哪儿几个面（顺序固定 l→r→t→b，画 DOM 和热点高亮都按这个顺序）
function flowSides(t) {
  var s = String((t && t.sides) || 'lr'), out = [];
  if (s.indexOf('l') >= 0) out.push('l');
  if (s.indexOf('r') >= 0) out.push('r');
  if (s.indexOf('t') >= 0) out.push('t');
  if (s.indexOf('b') >= 0) out.push('b');
  return out.length ? out : ['l', 'r'];
}
function flowClampN(v, a, b) { return v < a ? a : (v > b ? b : v); }
// 路径有没有写全（必须带盘符或 UNC，否则写了也打不开）
function flowPathOk(p) {
  var s = String(p || '').trim();
  return /^[A-Za-z]:[\\/]/.test(s) || /^\\\\/.test(s);
}
// 本机地址有没有写全（工具节点 kind==='url' 用；只有 http/https）
function flowUrlOk(p) {
  return /^https?:\/\/\S+$/i.test(String(p || '').trim());
}
// 从地址里抠出 host:port（探测状态要连的这个口）—— 抠不出来返回 null
function flowUrlPort(p) {
  var m = /^https?:\/\/([^\/:]+)(?::(\d+))?/i.exec(String(p || '').trim());
  if (!m) return null;
  return { host: m[1], port: Number(m[2] || (String(p).toLowerCase().indexOf('https:') === 0 ? 443 : 80)) };
}
// ---- 接线口几何（2026-09-20 加：工具节点的口不再只有左右两个面）----
// 为什么单独抽成一层：以前"出线"永远在右边、"入线"永远在左边，画线的锚点是写死的
// (a.x + w, a.y + h/2) → (b.x, b.y + h/2)。控制台要在上下、工作台四面都要，写死就不够了。
// 现在：边记两端各自的方位（fs/ts），锚点按方位取；没记方位的老图按相对位置猜，画出来照样对。
var FLOW_DIRS = { l: { dx: -1, dy: 0 }, r: { dx: 1, dy: 0 }, t: { dx: 0, dy: -1 }, b: { dx: 0, dy: 1 } };
function flowAnchor(n, s, side) {
  var d = FLOW_DIRS[side] || FLOW_DIRS.r;
  var x = d.dx < 0 ? n.x : (d.dx > 0 ? n.x + s.w : n.x + s.w / 2);
  var y = d.dy < 0 ? n.y : (d.dy > 0 ? n.y + s.h : n.y + s.h / 2);
  return { x: x, y: y, dx: d.dx, dy: d.dy };
}
// 自动判方位时，**只从"目标类型真有的那几个口"里挑**：挑最正对来源节点的那一面。
// 为什么要这一层：工具/方式类现在只有上下两个口，要是照老算法把线落到它的左口，
//   箭头会贴在一面根本没有接线口的边上（看着像坏了）。老图存在边上的 fs/ts 照旧不做改动。
function flowFacingSide(b, sb, ax, ay, allow) {
  var cx = b.x + sb.w / 2, cy = b.y + sb.h / 2;
  var vx = ax - cx, vy = ay - cy;
  var len = Math.sqrt(vx * vx + vy * vy) || 1;
  var best = allow[0], bestScore = -Infinity;
  allow.forEach(function (s) {
    var d = FLOW_DIRS[s];
    var sc = (vx * d.dx + vy * d.dy) / len;
    if (sc > bestScore) { bestScore = sc; best = s; }
  });
  return best;
}
function flowEdgeSides(a, sa, b, sb, tb) {
  var ax = a.x + sa.w / 2, ay = a.y + sa.h / 2, bx = b.x + sb.w / 2, by = b.y + sb.h / 2;
  var auto = (Math.abs(bx - ax) >= Math.abs(by - ay))
    ? (bx >= ax ? { fs: 'r', ts: 'l' } : { fs: 'l', ts: 'r' })
    : (by >= ay ? { fs: 'b', ts: 't' } : { fs: 't', ts: 'b' });
  if (tb) {
    var allow = flowSides(tb);
    if (allow.indexOf(auto.ts) < 0) auto.ts = flowFacingSide(b, sb, ax, ay, allow);
  }
  return auto;
}
function flowWireD(p1, p2) {
  var span = p1.dx ? Math.abs(p2.x - p1.x) : Math.abs(p2.y - p1.y);
  var k = Math.max(26, span * 0.45);
  return 'M ' + p1.x + ' ' + p1.y + ' C ' + (p1.x + p1.dx * k) + ' ' + (p1.y + p1.dy * k)
    + ', ' + (p2.x + p2.dx * k) + ' ' + (p2.y + p2.dy * k) + ', ' + p2.x + ' ' + p2.y;
}
function flowScreen(p, v) { return { x: p.x * v.k + v.x, y: p.y * v.k + v.y, dx: p.dx, dy: p.dy }; }
// 卡片副行只印前 16 个字（再长就把卡片撑成一行字，完整内容在 tooltip / ⧉ Markdown 里）
// ⚠ 2026-09-27 起卡片上不再有"截 16 字"的副行（见 flowHintOf），这个函数留给别处复用（导出/旧调用）。
function flowClip16(s) {
  var v = String(s == null ? '' : s);
  return v.length > 16 ? v.slice(0, 16) + '…' : v;
}
// ★2026-09-27 用户定（画布卡片改版 · 本批最重要的一处）★
// 卡片上那**唯一一行提示** = 这个节点「要求文字」的**第一句**，截到 ~40 字。
//   用户原话：「内容卡片只显示标题以及对应的图片视频或者音频以及提示，文案内容卡片只显示标题以及提示」——
//   以前那张卡是四行小字（描述 2 行 + 方式 + 前 16 字 + 段落秒数），字挤在一起就是用户说的"文字糊成一团"。
//   三件事都在这一处做完（别散到调用方，否则"提示行"的样子会各处不一样）：
//     ① 先按**换行**取第一段（要求文字常写成"第一行是要点、后面是细则"）⇒ 提示更像"一句话要点"；
//     ② 压成一行 + 去掉 markdown 记号（`**` / 反引号 / *斜体*）—— 卡片上不该看见星号；
//     ③ 按中文句读（。！？；）断第一句，仍超 40 字再截断加省略号。
function flowHintOf(s) {
  var lines = String(s == null ? '' : s).split('\n');
  var head = '';
  for (var i = 0; i < lines.length; i++) { if (flowOneLine(lines[i])) { head = lines[i]; break; } }
  if (!head) return '';
  var t = flowOneLine(head).replace(/\*\*/g, '').replace(/`/g, '').replace(/\*([^*]+)\*/g, '$1');
  var m = /^[^。！？!?；;]{1,60}/.exec(t);
  var first = (m ? m[0] : t).trim();
  if (first.length > 40) first = first.slice(0, 40) + '…';
  return first;
}
// 「要求文字」= 这个节点上"要什么 / 怎么做"的那一段（卡片提示行读它；没有它时那一行整行不显示）。
//   为什么按一张**优先级表**取而不是各类型写死：同一个节点上常常填了好几处（video = 情节 + 描述 + 字幕，
//   html = 要做什么 + 指令模板，preset = 步骤 + 指令）—— 卡片只印一处，就必须有唯一的裁决处，否则
//   "填了却看不见 / 两处打架"这类事会反复出现（这就是上一版 .flow-node-plot 只认第一个文本字段的毛病）。
//   顺序 = 越"这一段要什么"越靠前：情节 → 描述 → 要做什么 → 指令模板 → 默认干什么 → 来源/备注 → 步骤。
function flowReqText(n, t) {
  var order = ['plot', 'desc', 'purpose', 'prompt', 'duty', 'source', 'note', 'steps'];
  for (var i = 0; i < order.length; i++) {
    var v = n ? n[order[i]] : null;
    if (v == null) continue;
    if (Object.prototype.toString.call(v) === '[object Array]') v = (v || [])[0];   // steps 是数组（一行一步）
    var s = String(v).trim();
    if (s) return s;
  }
  return '';
}
// 内容节点的"给 AI 看的语义"（video 的 情节 + 用什么方式生成 / html 的 用途）拆成短句，
// 卡片副行和「⧉ Markdown」导出**共用这一份**（免得两处说法不一致）。
// 返回 [{ kind:'pick'|'text', key, label, text, raw }]，**空字段直接不出现** ⇒ 老图（没这些字段）一行都不会多。
// `key` = 节点上的字段名（导出时按它分节：情节/指令模板进「## 指令」，其余跟着节点走）—— 别省这一项。
function flowAiLines(n, t) {
  var out = [];
  if (t && t.pick) {
    // ⚠ 现在**没有任何类型**声明 pick 了（video 的「用什么方式生成」2026-09-26 已改成认连线，见该类型上的注释）。
    //   这一支是**通用能力**留着：以后哪个类型要"选项现算的下拉"（from:'tool'）直接写 pick 就行。
    var pv = String(n[t.pick.key] || '').trim();
    // 「未定」= 没选，等于空（下拉的默认项），不当成内容印出来
    if (pv && pv !== '未定') out.push({ kind: 'pick', key: t.pick.key, label: t.pick.label, text: '→ 用 ' + pv, raw: pv });
  }
  var texts = (t && t.texts) || [];
  texts.forEach(function (f) {
    var v = String(n[f.key] || '').replace(/\s+/g, ' ').trim();
    if (v) out.push({ kind: 'text', key: f.key, label: f.label, text: v, raw: v });
  });
  return out;
}
// 建节点时把类型表里声明的"预设值"抄到节点上（现在只有工具类的 `duty` 用得上）。
// 为什么放这儿而不是在 addNode 里写 if：以后加类型只要在类型行里写 `value: '…'`，建出来就带上了。
function flowTypeDefaults(t) {
  var out = {};
  ((t && t.texts) || []).forEach(function (f) { if (f.value != null) out[f.key] = f.value; });
  ((t && t.selects) || []).forEach(function (f) { if (f.value != null) out[f.key] = f.value; });
  return out;
}
// 卡片副行里"现算的复合值"（不是节点上的单个字段，得拼一下才能读）。
// 加类型时在类型行的 `subKeys` 里点名叫它们就行，不用改卡片代码。
var FLOW_SUB_FMT = {
  // 起止秒：两个数字都允许空（用户要求"允许只填一个"）—— 只填一个时写成"5s 起 / 到 15s"，别显示成 5-undefined
  secs: function (n) {
    var a = String(n.t0 == null ? '' : n.t0).trim(), b = String(n.t1 == null ? '' : n.t1).trim();
    if (!a && !b) return '';
    if (a && b) return a + '-' + b + 's';
    return a ? a + 's 起' : '到 ' + b + 's';
  },
  // 预设的步骤数（卡片上让人一眼看出这套做法有几步）
  stepCount: function (n) {
    var k = flowPresetSteps(n.steps).length;
    return k ? k + ' 步' : '';
  },
  // 素材性质（2026-09-23 第七轮 + 修正 + 第十一轮）：待生成 ⇒ "待生成 → 文件名"（没填文件名就用存到文件夹的末段）；
  // 已有素材 ⇒ "已有素材"；老图没有 mode ⇒ 空串 ⇒ 卡片副行零变化。
  genDir: function (n) {
    var m = String(n.mode || '').trim();
    if (m === FLOW_MODE_GEN) {
      var f = String(n.fname || '').trim();
      var seg = flowDirSeg(flowDirOf(n));
      var ext = flowFmtExt(n, flowType(n.type));
      var show = f ? (f + (ext ? '.' + ext : '')) : seg;
      return '待生成' + (show ? ' → ' + show : '');
    }
    if (m === FLOW_MODE_REF) return '已有素材';
    return '';
  }
};
// 卡片副行（第二/三行的"关键字段一句话"）：按类型表声明的 subKeys 顺序拼，空字段自动不出现。
function flowSubLine(n, t) {
  var keys = (t && t.subKeys) || [], out = [];
  keys.forEach(function (k) {
    var f = FLOW_SUB_FMT[k];
    var v = f ? f(n) : String(n[k] == null ? '' : n[k]).replace(/\s+/g, ' ').trim();
    if (v) out.push(v);
  });
  return out.join(' · ');
}
// 「⧉ Markdown」专用的字段清单 = 卡片那份 + 下拉/数字栏（卡片上放不下，但会话需要）。
// 跳过 `ui:true` 的纯界面栏（例：预设的"预览形式"是给人挑的，跟做法本身无关）。
function flowFieldLines(n, t) {
  var out = flowAiLines(n, t);
  ((t && t.selects) || []).forEach(function (f) {
    if (f.ui) return;
    var v = String(n[f.key] == null ? '' : n[f.key]).trim();
    if (v) out.push({ kind: 'sel', key: f.key, label: f.label, text: v, raw: v });
  });
  // 生成路径（dirs，2026-09-23 第七轮）：只打印"填了"的那一行（空着不进 Markdown）
  ((t && t.dirs) || []).forEach(function (f) {
    var v = String(n[f.key] == null ? '' : n[f.key]).trim();
    if (v) out.push({ kind: 'dir', key: f.key, label: f.label, text: v, raw: v });
  });
  ((t && t.nums) || []).forEach(function (f) {
    var v = String(n[f.key] == null ? '' : n[f.key]).trim();
    if (v) out.push({ kind: 'num', key: f.key, label: f.label, text: v, raw: v });
  });
  return out;
}
// 本地文件 → file:// 地址（卡片缩略图 / 首帧要用）。
// 为什么只认盘符开头的绝对路径：相对路径在这儿没有"当前目录"可言，拼出来必然是错的（不如不显示）。
function flowFileUrl(p) {
  var s = String(p || '').trim().replace(/\\/g, '/');
  if (!/^[A-Za-z]:\//.test(s)) return '';
  return 'file:///' + encodeURI(s).replace(/#/g, '%23').replace(/\?/g, '%3F');
}
// 文件夹路径的末段名（"<视频工作流>" → "成片"；空/不合法 → ''）—— 卡片副行/状态点显示"存到哪"用
function flowDirSeg(p) {
  var s = String(p || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!s) return '';
  return s.split('/').pop() || '';
}
// 图上最多给几个**视频**节点抽首帧（超过就退回图标）。为什么要有这道闸门：
// 视频首帧 = 真要解码（不是读个文件头），一张卡一个 <video preload="metadata">，图上十几个就够让这台 16 GB 的机器发涩；
// 图片是静态解码、便宜，所以**不设限**。觉得卡就往下调这个数（调到 0 = 视频一律只显示图标）。
var FLOW_VIDEO_THUMB_MAX = 8;
function flowCountType(g, typeId) {
  var k = 0;
  (g.nodes || []).forEach(function (n) { if (n.type === typeId) k++; });
  return k;
}
// 预设的步骤清单：一行一步 —— 顺手把行首的 "1." / "1、" / "-" 这些序号剥掉（导出时我们自己编号，
// 剥掉才不会出现"1. 1. 写 HTML"这种双序号）。
function flowPresetSteps(s) {
  return String(s == null ? '' : s).split('\n')
    .map(function (x) { return x.replace(/^\s*(?:\d+\s*[.、)）]|[-*·])\s*/, '').trim(); })
    .filter(function (x) { return !!x; });
}
// 「成片时间线」的编号：沿**主线（seq）**把内容节点串起来，从"没有入边的头"往下走，按走的顺序 ① ② ③…
// 卡片右上角的角标和导出的 Markdown **共用这一份顺序** ⇒ 两处永远不会打架（这是用户要的"顺序不靠眼睛数位置"）。
// 环（有人连成圈）时也要能出结果：头找不到就从第一个有连线的节点起步，走不动就停。
function flowSeqOrder(g) {
  var byId = {}, out = {}, inn = {};
  (g.nodes || []).forEach(function (n) { byId[n.id] = n; });
  (g.edges || []).forEach(function (e) {
    var a = byId[e.from], b = byId[e.to];
    if (!a || !b || e.from === e.to) return;
    if (flowWireKind(e, a, b) !== 'seq') return;
    (out[e.from] = out[e.from] || []).push(e.to);
    (inn[e.to] = inn[e.to] || []).push(e.from);
  });
  var heads = (g.nodes || []).map(function (n) { return n.id; }).filter(function (id) { return out[id] && !inn[id]; });
  if (!heads.length) heads = (g.nodes || []).map(function (n) { return n.id; }).filter(function (id) { return out[id] || inn[id]; });
  var order = [], seen = {};
  heads.forEach(function (h) {
    var cur = h;
    while (cur && !seen[cur]) {
      seen[cur] = 1; order.push(cur);
      var nx = (out[cur] || []).filter(function (id) { return !seen[id]; });
      cur = nx.length ? nx[0] : null;
    }
  });
  // 图上**一条主线都没有**时（刚建的空图、或者用户只连了方式/依据线）：退回"按位置把内容节点从左到右排一遍"。
  //   为什么不干脆空着：角标和导出的「## 成片时间线」是同一份顺序，一起空掉的话用户看到的是"没反应"；
  //   退回按位置排之后，一旦连上第一条主线，两处会同时切成"按连线"的顺序（不需要任何额外操作）。
  if (!order.length) {
    (g.nodes || []).slice()
      .filter(function (n) { return flowCatOf(flowType(n.type)).id === 'content'; })
      .sort(function (a, b) { return (a.x - b.x) || (a.y - b.y); })
      .forEach(function (n) { order.push(n.id); });
  }
  return order;
}
var FLOW_NUMS = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';
function flowNum(i) { return FLOW_NUMS.charAt(i) || ('(' + (i + 1) + ')'); }
// 某个内容节点是"谁做出来的"：把落在它身上的**方式线**来源，再往上（依据线/方式线都算）追一层，
// 全按 x 从左到右排 —— 就是用户要的"方式链 A: ① … → ② … → ③ …"。返回节点数组（不含它自己）。
function flowHowChain(g, nodeId) {
  var byId = {}, seen = {}, chain = [];
  (g.nodes || []).forEach(function (n) { byId[n.id] = n; });
  var push = function (a) {
    if (!a || seen[a.id] || a.id === nodeId) return;
    seen[a.id] = 1; chain.push(a);
    (g.edges || []).forEach(function (e) {
      if (e.to !== a.id) return;
      var p = byId[e.from];
      if (p && !seen[p.id] && p.id !== nodeId) push(p);
    });
  };
  (g.edges || []).forEach(function (e) {
    if (e.to !== nodeId) return;
    var a = byId[e.from], b = byId[e.to];
    if (a && b && flowWireKind(e, a, b) === 'how') push(a);
  });
  chain.sort(function (a, b) { return (a.x - b.x) || (a.y - b.y); });
  return chain;
}
// 默认图 = 空画布上先摆一个「文案」节点（用户："先添加第一个节点 1.文案"）
function flowSeedGraph() {
  return {
    v: 2,
    nodes: [{ id: 'n1', type: 'text', name: '文案', desc: '', path: '', x: 24, y: 24 }],
    edges: []
  };
}
function flowLoadGraph(key) {
  try {
    var raw = localStorage.getItem(key);
    if (!raw) return null;
    var o = JSON.parse(raw);
    if (!o || o.v !== 2 || !Array.isArray(o.nodes)) return null;   // v1 的老示例图不再兼容：忽略，重新起一张
    o.nodes.forEach(function (n) {
      if (!n.type) n.type = 'text';
      if (n.name == null) n.name = flowType(n.type).newName;
      if (n.desc == null) n.desc = '';
      if (n.path == null) n.path = '';
    });
    if (!Array.isArray(o.edges)) o.edges = [];
    return o;
  } catch (e) { return null; }
}
// ---- 画布快照：把整张图落一份到磁盘（2026-09-23 第十二轮 · vw-ai 会话加）----
// 为什么：画布原先只有「⧉ Markdown 复制 → 人粘给 AI」这一条读法（见画布项目信息 §一），每读一次都要人动手；
//   右下「AI·视频工作流」的常驻会话想"按画布上的流程干活"，就得能自己读到图。
// 怎么配：场景 json 的面板里写 `"snapshotDir": "<盘根>:\\…\\画布快照"` ⇒ 该面板每次保存都写一份 JSON 快照；
//   **没配 = 一个字都不写**（别的场景 / 别的 flow 面板行为完全不变）。
// 写盘走宿主 IPC `app.file.write`（只认 D/E 盘、自动建目录、临时文件+改名原子落盘）；失败静默，绝不影响画布本身。
function flowSnapFile(key, dir, ext) {
  return String(dir).replace(/[\\/]+$/, '') + '\\' + String(key).replace(/[^A-Za-z0-9._-]/g, '_') + '.' + ext;
}
function flowSnapWrite(key, dir, ext, text) {
  try {
    const w = (typeof window !== 'undefined' && window.app && window.app.file && window.app.file.write) ? window.app.file.write : null;
    if (!dir || !w) return false;
    const p = w(flowSnapFile(key, dir, ext), String(text == null ? '' : text));
    if (p && typeof p.catch === 'function') p.catch(function () { /* 写不了就算了：画布不靠它 */ });
    return true;
  } catch (e) { return false; }
}
function flowSaveGraph(key, g, snapDir) {
  let ok = true;
  try { localStorage.setItem(key, JSON.stringify(g)); } catch (e) { ok = false; }
  // 快照 = 图原样在顶层（这份文件本身就是一张合法 v2 图，将来要导回去也认）+ 两个记账字段
  try {
    if (snapDir) {
      const snap = Object.assign({}, g, { savedAt: new Date().toISOString(), snapKey: key });
      flowSnapWrite(key, snapDir, 'json', JSON.stringify(snap, null, 2));
    }
  } catch (e) { wbWarn(e) }
  return ok;
}
// ★2026-09-26★ 会话填画布（AI 反向填）：把「import 文件」装进 localStorage。
//   文件 = `<快照目录>\app.flow.<面板id>.import.json`，本身就是一张合法 v2 图（多带 savedAt 当版本号）。
//   force=true 忽略版本号强装（给手动按钮用）。返回 Promise<{ok, nodes, why}>；
//   画布 DOM 在挂载时就建好了 ⇒ 装完**只能重载界面**才算数，所以调用方拿到 ok 后自己调 flowRedrawUI()。
function flowImportLoad(key, snapDir, force) {
  return new Promise(function (resolve) {
    try {
      const w = window.app && window.app.file;
      if (!snapDir || !w || !w.read) { resolve({ ok: false, why: '没配快照目录（或没有读文件的能力）' }); return; }
      const stampKey = key + '.importedAt';
      w.read(flowSnapFile(key, snapDir, 'import.json')).then(function (res) {
        try {
          if (!res || !res.ok || !res.text) { resolve({ ok: false, why: '还没有 import 文件' }); return; }
          const o = JSON.parse(res.text);
          if (!o || o.v !== 2 || !Array.isArray(o.nodes)) { resolve({ ok: false, why: 'import 文件不是合法 v2 图' }); return; }
          const stamp = String(o.savedAt || '');
          if (!stamp) { resolve({ ok: false, why: 'import 文件缺 savedAt（没法判断新旧）' }); return; }
          if (!force && localStorage.getItem(stampKey) === stamp) { resolve({ ok: false, why: '这份图已经装过了' }); return; }
          localStorage.setItem(key, JSON.stringify(o));
          localStorage.setItem(stampKey, stamp);
          resolve({ ok: true, nodes: o.nodes.length });
        } catch (e) { resolve({ ok: false, why: '装不进去：' + String((e && e.message) || e) }); }
      }).catch(function () { resolve({ ok: false, why: '还没有 import 文件' }); });
    } catch (e) { resolve({ ok: false, why: String((e && e.message) || e) }); }
  });
}
// 重绘 = 走壳里的「⟳ 刷新当前场景」（热重载渲染层 + 重挂当前场景，**不重载页面**、不动 Harness 对话）。
//   ⛔ 不许用 location.reload()：整页重载会连所有 webview 面板、其它场景的临时状态一起刷掉，
//   而且 check-injected.mjs 有硬判据「location.reload() 必须恰好 1 处」（只留给那条带三道防护的直达通道）。
function flowRedrawUI() { try { const b = document.getElementById('btn-refresh'); if (b) b.click(); } catch (e) { wbWarn(e) } }
// 看门狗：每 5 秒看一次 import 文件 —— **会话一有动作（写了新图），画布就自己刷**，不用人去点。
//   ⚠ 定时器必须建在**渲染器函数体内**：check-gui 第 4 项按"renderers.X 的行区间"数 setInterval(
//   （顶层函数会被算进上一个渲染器 reserved 的区间 ⇒ 误报"没返回 cleanup"），而 flow 末尾本来就有
//   `return () => {…}` 那个清理函数，在那儿把它 clearInterval 掉就合规。见本文件 flow 内的同名局部实现。
// （flowFindView 已挪到文件顶部「面板渲染器」那一段 —— flow 与程序开发组都要用它，
//   留在这里会被 flow 分区一起切走，别处就调不到了。）
// 复制到剪贴板：navigator.clipboard 在 file:// 下不一定给权限（还要求文档聚焦），
// 所以用跟 srCopy 一样的 textarea + execCommand 老办法（这个在 Electron 渲染层一直好使）
function flowCopyText(text) {
  try {
    var ta = document.createElement('textarea');
    ta.value = String(text == null ? '' : text);
    ta.style.position = 'fixed'; ta.style.left = '-9999px'; ta.style.top = '0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, ta.value.length);
    var ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch (e) { return false; }
}

// ============ 多画布（一个 flow 面板里放几张图，像浏览器标签栏）============
// ★AI 读取兼容契约（2026-09-27 定：会话侧按固定路径读画布，这几条一个字都不许变）★
//   第 1 张「默认画布」key = `app.flow.<面板id>` ⇒ 快照仍是 `app.flow.<面板id>.json` / `.import.json`
//     / `.running.json` / `.md`（`_看画布.mjs`、技能 `video-workflow-canvas`、`_工具\_标记运行.mjs` 等全按这个路径写死）
//   第 2/3 张 key = `app.flow.<面板id>.2` / `.3`（`flowSnapFile` 就是拼 key ⇒ 文件名自动成 `….2.json` 等）
//   清单文件 = `<快照目录>\app.flow.<面板id>.canvases.json`：
//     {"v":1,"active":1,"limit":3,"list":[{"n":1,"key":"app.flow.<面板id>","title":"默认画布"},…]}
//     **每次新建 / 切换 / 改名 / 删除都重写它**（这是会话侧"现在有几张画布、看的是第几张"的唯一入口）
//   ⚠ 本文件是**热更新**的（点 ⟳ 会在同一个全局上下文里把整份脚本重新求值一次）⇒ 模块级声明一律 var/function；
//     用 const/let 会 "Identifier has already been declared"（整份脚本直接不执行、面板全白）。函数体内的 const/let 不受影响。
var FLOW_CANVAS_LIMIT = 3;                       // 上限 3 张（用户 2026-09-27 点名）
function flowCanvasKeyOf(baseKey, n) { return (Number(n) || 1) <= 1 ? baseKey : baseKey + '.' + Number(n); }
function flowCanvasTitleOf(n) { return (Number(n) || 1) <= 1 ? '默认画布' : '画布 ' + Number(n); }
// 清单规整：编号只认 1..上限 内不重复的整数、key **一律由 baseKey 现推**（不认清单里写的 key，防手改串台）、
//   active 必须落在 list 里。坏数据就地修好再用 —— 会话侧只读不写，所以这里必须防"人把清单改坏"。
function flowCanvasNorm(baseKey, raw) {
  var out = { v: 1, active: 1, limit: FLOW_CANVAS_LIMIT, list: [] };
  var byN = {};
  try {
    if (raw && typeof raw === 'object' && Array.isArray(raw.list)) {
      raw.list.forEach(function (it) {
        var n = Math.floor(Number(it && it.n));
        if (!(n >= 1 && n <= FLOW_CANVAS_LIMIT) || byN[n]) return;
        var t = String((it && it.title) || '').trim();
        byN[n] = { n: n, key: flowCanvasKeyOf(baseKey, n), title: t ? t.slice(0, 20) : flowCanvasTitleOf(n) };
      });
    }
  } catch (e) { wbWarn(e) }
  if (!byN[1]) byN[1] = { n: 1, key: baseKey, title: flowCanvasTitleOf(1) };
  Object.keys(byN).map(Number).sort(function (a, b) { return a - b; }).forEach(function (n) { out.list.push(byN[n]); });
  var act = Math.floor(Number(raw && raw.active));
  out.active = out.list.some(function (x) { return x.n === act; }) ? act : 1;
  return out;
}
function flowCanvasLoad(baseKey) {
  var raw = null;
  try { raw = JSON.parse(localStorage.getItem(baseKey + '.canvases') || 'null'); } catch (e) { raw = null; }
  return flowCanvasNorm(baseKey, raw);
}

renderers.flow = (body, meta, head) => {
  const SVGNS = 'http://www.w3.org/2000/svg';
  const pid = String(meta.id || 'flow');
  // ★多画布（2026-09-27）★ baseKey = 第 1 张「默认画布」的 key（**契约：一个字符都不许变**，见本文件里那段说明）；
  //   storeKey = **当前显示的那张**（切标签就换它）—— 下面所有落盘/读盘/快照/看门狗/运行灯轮询一律按它走。
  const baseKey = 'app.flow.' + pid;
  const canvasesKey = baseKey + '.canvases';        // 清单在本机 localStorage 里那份（磁盘那份在快照目录：<baseKey>.canvases.json）
  const canvases = flowCanvasLoad(baseKey);         // 同步读清单（坏数据自动修好）；active 决定一进来显示哪张
  let storeKey = flowCanvasKeyOf(baseKey, canvases.active);
  const snapDir = String(meta.snapshotDir || '');   // 画布快照目录（场景 json 里配；没配就只走 localStorage，不落盘）
  body.classList.add('flow-panel');
  // 面板体本来就是 flex（.panel-body.flow-panel），标签栏要**横在最上面** ⇒ 这里改成"列"。
  //   ⚠ 只写在本面板这一个元素的内联样式上：不动外层 .panel-body 规则、不动 styles.css、更不动外壳。
  body.style.flexDirection = 'column';
  // 多画布标签栏：像浏览器标签 —— 当前那张高亮、每张显示标题、右侧「＋」（到上限置灰 + tip「上限 3 个」）、
  //   非默认那张标签上带 ×。位置 = flow 面板自己的 body 里、.flow-bar（浮在画布上那条工具栏）之上。
  //   ⛔ 不碰标题栏/外壳（main.js / renderer.js / index.html 一律没动）⇒ 点 ⟳ 就生效，不用重启 GUI。
  const ensureCanvasCss = () => {
    // 样式**注入在本文件里**（和"跑着灯"的 ensureRunCss 同一套做法）：只改 renderers.js，⟳ 即生效。
    //   版本判据必须有：点 ⟳ 只重新求值本文件、不重建 DOM ⇒ 旧 <style> 还在 head 里，同 id 直接 return 就没法更新。
    const VER = 'v1-tabs';
    const old = document.getElementById('kun-flow-canvas-css');
    if (old && old.getAttribute('data-ver') === VER) return;
    if (old && old.parentNode) old.parentNode.removeChild(old);
    const st = document.createElement('style');
    st.id = 'kun-flow-canvas-css';
    st.setAttribute('data-ver', VER);
    st.textContent = [
      // 标签栏本体：横在最上面一条，底色比画布深一点、下沿一条分隔线（看着就是"浏览器标签栏"）
      '.flow-tabs{flex:0 0 auto;display:flex;align-items:flex-end;gap:3px;padding:5px 8px 0;'
        + 'background:var(--bg-panel);border-bottom:1px solid var(--border);overflow:hidden;}',
      '.flow-tabs-list{display:flex;align-items:flex-end;gap:3px;min-width:0;overflow:hidden;}',
      // 单个标签：默认是"没选中的标签"（暗、贴底），选中的那张亮起来 + 顶部一条类别色高亮
      '.flow-tab{display:flex;align-items:center;gap:5px;max-width:190px;padding:4px 8px 5px;margin-bottom:-1px;'
        + 'border:1px solid var(--border);border-bottom:0;border-radius:7px 7px 0 0;'
        + 'background:var(--bg);color:var(--text-dim);font:11.5px/1.5 var(--sans);cursor:pointer;'
        + 'user-select:none;white-space:nowrap;}',
      '.flow-tab:hover{background:var(--bg-panel-hover);color:var(--text);}',
      '.flow-tab.on{background:var(--bg-panel);color:var(--text);font-weight:600;'
        + 'border-color:var(--accent);box-shadow:inset 0 2px 0 var(--accent);}',
      '.flow-tab-name{overflow:hidden;text-overflow:ellipsis;}',
      '.flow-tab-x{border:0;background:transparent;color:inherit;opacity:.5;font-size:13px;line-height:1;'
        + 'padding:0 2px;border-radius:4px;cursor:pointer;}',
      '.flow-tab-x:hover{opacity:1;background:rgba(255,90,90,.22);color:#ff8c8c;}',
      '.flow-tab-edit{width:108px;font:11.5px var(--sans);background:var(--bg);color:var(--text);'
        + 'border:1px solid var(--accent);border-radius:4px;padding:1px 4px;outline:none;}',
      '.flow-tab-add{border:1px solid var(--border);border-bottom:0;border-radius:7px 7px 0 0;background:var(--bg);'
        + 'color:var(--text-dim);font-size:13px;line-height:1;padding:5px 9px;margin-bottom:-1px;cursor:pointer;}',
      '.flow-tab-add:hover{background:var(--bg-panel-hover);color:var(--text);}',
      '.flow-tab-add:disabled,.flow-tab-add.off{opacity:.38;cursor:not-allowed;filter:grayscale(1);}',
      '.flow-tabs-hint{margin-left:auto;padding:0 0 6px 8px;font-size:10.5px;color:var(--text-dim);opacity:.75;white-space:nowrap;}',
    ].join('\n');
    (document.head || document.body).appendChild(st);
  };
  const tabBar = el('div', 'flow-tabs');
  tabBar.dataset.role = 'flow-canvas-tabs';
  const tabList = el('div', 'flow-tabs-list');
  const tabsInfo = el('span', 'flow-tabs-hint', '');
  const tabAdd = el('button', 'flow-tab-add', '＋');
  tabAdd.type = 'button';
  tabAdd.dataset.role = 'flow-canvas-add';
  tabAdd.addEventListener('click', () => { canvasAdd(); });
  tabBar.appendChild(tabList);
  tabBar.appendChild(tabAdd);
  tabBar.appendChild(tabsInfo);
  body.appendChild(tabBar);   // ⚠ 必须排在 viewport 之前 append：body 已是 flex 列，先来的在上面

  // ★2026-09-26★ AI 反向填画布（会话写图 → 面板自己装载，不用人点"导入"）：
  //   会话往快照目录写 `app.flow.<id>.import.json`（= 一张合法 v2 图，自带 savedAt 当版本号）；
  //   面板挂载时若它比"上次装过的那份"新 ⇒ 写进 localStorage 并重挂一次（图在挂载时就被读出来建 UI 了，
  //   所以装载只能发生在"下一次挂载"）。**绝不会盖掉用户之后的改动**：装完记下那份 savedAt，之后不再动作。
  //   ⚠ 重挂走壳里的「⟳ 刷新当前场景」（= 热重载渲染层 + 重挂当前场景），**不许再用 location.reload()**：
  //   那是整页重载，会把整个工作台连同所有 webview 面板一起刷掉（正在跑的会话、其它场景的临时状态全丢）；
  //   而且 check-injected.mjs 有硬判据「location.reload() 必须**恰好 1 处**（只留给带预算/键比对/时间戳三道
  //   防护的直达通道）」—— 这里多一处就红灯，两处都删同样是红灯。
  //   点 ⟳ 不会自刷成环：stampKey 已记下这份 savedAt，重挂后 flowImportOnce 一开始就 return。
  (function flowImportOnce() {
    try {
      const w = window.app && window.app.file;
      if (!snapDir || !w || !w.read) return;
      const impPath = flowSnapFile(storeKey, snapDir, 'import.json');
      const stampKey = storeKey + '.importedAt';
      w.read(impPath).then(function (res) {
        try {
          if (!res || !res.ok || !res.text) return;
          const o = JSON.parse(res.text);
          if (!o || o.v !== 2 || !Array.isArray(o.nodes)) return;
          const stamp = String(o.savedAt || '');
          if (!stamp || localStorage.getItem(stampKey) === stamp) return;
          localStorage.setItem(storeKey, JSON.stringify(o));
          localStorage.setItem(stampKey, stamp);
          setTimeout(function () {
            try {
              const btn = document.getElementById('btn-refresh');   // 壳里的「⟳ 刷新当前场景」
              if (btn) btn.click();   // 按钮不存在（异常壳）就只留 localStorage 那份，下次挂载自然读到
            } catch (e) { wbWarn(e) }
          }, 150);
        } catch (e) { wbWarn(e) }
      }).catch(function () { /* 文件不存在 = 常态，静默 */ });
    } catch (e) { wbWarn(e) }
  })();
  // 挂载时先自动装一次（有新版才装），再挂上 5 秒一次的看门狗 —— 会话写完图，画布自己就刷新。
  flowImportLoad(storeKey, snapDir, false).then(function (r) { if (r && r.ok) setTimeout(flowRedrawUI, 150); });
  // 看门狗：每 5 秒看一次 import 文件 —— 会话一写新图，画布就自己刷（用户 2026-09-26 点名"有动作就主动刷画布"）。
  //   ⚠ 定时器就建在这里（**渲染器函数体内**）；末尾那个 `return () => {…}` 里 clearInterval 掉 ⇒ check-gui 第 4 项合规。
  //   ★多画布★ 定时器**按 key 建**：切标签时先 watchDetach(旧 key) 再 watchAttach(新 key)
  //   ⇒ 绝不留"指向旧画布"的定时器在后台对着旧 key 轮询（那是多画布最容易出的坑）。
  function watchAttach(key) {
    try {
      window.__kunFlowWatch = window.__kunFlowWatch || {};
      if (!window.__kunFlowWatch[key]) {
        window.__kunFlowWatch[key] = setInterval(function () {
          flowImportLoad(key, snapDir, false).then(function (r) { if (r && r.ok) flowRedrawUI(); });
        }, 5000);
      }
    } catch (e) { wbWarn(e) }
  }
  function watchDetach(key) {
    try {
      if (window.__kunFlowWatch && window.__kunFlowWatch[key]) {
        clearInterval(window.__kunFlowWatch[key]);
        delete window.__kunFlowWatch[key];
      }
    } catch (e) { wbWarn(e) }
  }
  watchAttach(storeKey);
  let g = flowLoadGraph(storeKey);
  // 🔍 挂载心跳（诊断用）：面板**每一次真正挂载**都写一次 —— 远程就能判断"画布到底有没有重建过新实例"。
  //   配合 pollRunning 里那份 beat.json：mount 有、beat 没有 ⇒ 实例在但轮询死了；两个都没有 ⇒ 实例根本没重建。
  try { flowSnapWrite(storeKey, snapDir, 'mount.json', new Date().toISOString()); } catch (e) { wbWarn(e) }
  if (!g) g = flowSeedGraph();
  // 一进来就落一次（种子图 / 老图都算）：localStorage 照旧，配了快照目录就顺手把磁盘那份也刷新，
  // 这样"打开过画布"就等于"AI 会话立刻能读到图"，不用等人点一次 ⧉ Markdown。
  flowSaveGraph(storeKey, g, snapDir);
  let view = { x: 16, y: 44, k: 1 };
  let sel = null;                    // { type:'node'|'edge', id }
  let nodeEls = {};                  // id -> DOM
  let dragMove = null, dragPan = null, dragWire = null;
  let seq = 0;
  let pathStat = {};                 // path -> { exists, size }：节点第三行的 ✓/⚠（异步查，查完重画）
  let checking = false;              // 正在批量查路径状态（防重入）
  let checkAgain = false;            // 查的当中又存了新路径 ⇒ 这一轮收尾后再补一轮（见 checkPaths 末尾）
  let netStat = {};                  // 'host:port' -> { open, at, noApi }：控制台/工作台的状态点
  let netBusy = false;               // 正在探端口（防重入：一轮没探完不发下一轮）
  let thumbBudget = 0;               // 本帧还剩几个"视频首帧"名额（见 FLOW_VIDEO_THUMB_MAX，每帧在 render 开头重置）
  let bubbleEl = null;               // 落点判型的小气泡（同时只留一个，关的时候一起清）
  let bubbleTimer = null;            // 气泡的自动消失定时器（cleanup 里要清掉，不然面板销毁后还在响）
  const previewId = String(meta.viewPanel || '');   // 双击节点时把文件摊到哪个预览面板（场景 json 里配）

  const viewport = el('div', 'flow-viewport');
  viewport.tabIndex = 0;
  const world = el('div', 'flow-world');
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('class', 'flow-wires');
  const wireLayer = document.createElementNS(SVGNS, 'g');
  svg.appendChild(wireLayer);
  const tempWire = document.createElementNS(SVGNS, 'path');
  tempWire.setAttribute('class', 'flow-wire-temp');
  tempWire.style.display = 'none';
  svg.appendChild(tempWire);
  viewport.appendChild(world);
  viewport.appendChild(svg);
  body.appendChild(viewport);

  // ---- 左上工具条（浮在画布上，不占画布高度） ----
  // ★四个添加入口，一类一个★（用户 2026-09-21：「添加节点分一下类，内容、工具、看板节点都要有一个自己的添加节点」，
  //   同日再补第四类 **方式节点**）—— 以前是一个混着 12 个类型的「＋ 节点 ▾」，一摞到底；
  //   现在**按类拆成四个按钮、各带自己的分类色**，每个菜单里只有这一类的类型，还带一句 tip。
  //   四个菜单**天生互斥**：showMenu() 第一件事就是 closeMenu()，点第二个按钮时前一个自己就关了。
  //   顺序 = FLOW_ADD_ORDER（内容 / 方式 / 工具 / 看板），本批与 FLOW_CATS 统一成同一个顺序。
  //   ⚠ 不再保留"混在一起的第五个入口"（用户明说别留）。
  const bar = el('div', 'flow-bar');
  const mkBtn = (label, title) => {
    const b = el('button', 'file-refresh', label);
    b.type = 'button';
    b.title = title || '';
    return b;
  };
  const addBtns = {};
  FLOW_ADD_ORDER.forEach(cid => {
    const c = flowCat(cid);
    const b = mkBtn('＋ ' + c.name + ' ▾', '加一个' + c.name + '（只列这一类的类型）\n' + c.name + '：' + c.hint);
    b.dataset.cat = c.id;         // 让探针/自检认得出"哪个按钮是哪一类"
    b.style.color = flowCatColor(c);      // 视觉上也用各分类自己的颜色（按主题取色）（用户允许"小圆点或文字色即可"）
    b.addEventListener('click', () => openAddMenu(c, b));
    addBtns[c.id] = b;
    bar.appendChild(b);
  });
  const fitBtn = mkBtn('⤢ 适应', '缩放到能看见全部节点');
  const tidyBtn = mkBtn('⇥ 整理', '按连线顺序重新排成左→右的列');
  const chkBtn = mkBtn('⟳ 状态', '重新检查：节点的文件在不在（✓ 在 / ⚠ 找不到）、控制台/工作台的端口通不通（绿点/红点）');
  const mdBtn = mkBtn('⧉ Markdown', '把这张图复制成 Markdown 大纲（粘给 AI 看 / 落进项目信息）');
  const clrBtn = mkBtn('🗑 清空', '清空整张图（节点和连线都删掉）');
  [fitBtn, tidyBtn, chkBtn, mdBtn, clrBtn].forEach(x => bar.appendChild(x));
  // ★2026-09-27 用户定★ 「▤ 物理科普短视频」= 一键套用内置模板（就放在工具栏那四个「＋ …节点」入口后面）。
  //   用户原话：「目前这整个任务流是专门属于（物理科普短视频）你可以把这个模板保存下来放在视频群工作流标题栏后面」。
  //   套用只换**图**（节点 + 连线）：磁盘上的文件一个都不动（和「🗑 清空」同一套写法：g = {...}; sel = null; save(); render()）。
  //   路径一律留空 ⇒ 靠"项目文件夹继承"派生（见 flowDirOf / render 里那两行）；单个节点自己填了「存到文件夹」就以它为准。
  // ★2026-09-27 用户要求：模板改成**下拉**（「不然模板多了位置不够」）★
  //   原来是一模板一颗按钮 ⇒ 模板一多工具栏就挤爆。现在跟四个「＋ …节点 ▾」同一套：
  //   一颗「▤ 模板 ▾」，菜单里列模板（现在是 1 个：物理科普短视频），**以后加模板只往 FLOW_TEMPLATES 里加一项**。
  const FLOW_TEMPLATES = [FLOW_TPL_PHYSICS, FLOW_TPL_CODEVIDEO];
  const applyTemplate = (tpl) => {
    const cur = (g.nodes || []).length;
    if (cur && !window.confirm('套用「' + tpl.name + '」模板会**替换**当前画布上的 ' + cur + ' 个节点和连线。\n\n磁盘上的文件一个都不动，但画布现在的排列会没了 —— 建议先点「⧉ Markdown」留一份，或先「⟳ 刷新当前场景」存一次快照。\n\n确定套用吗？')) return;
    const cp = x => JSON.parse(JSON.stringify(x));
    g = { v: 2, nodes: tpl.nodes.map(cp), edges: tpl.edges.map(cp) };
    sel = null; save(); render();
    say('已套用「' + tpl.name + '」模板 —— 给「项目文件夹」填一次路径，其余节点自动派生；单个节点也能手改');
  };
  const tplBtn = mkBtn('▤ 模板 ▾', '内置模板：一键套用一条完整任务流（只载入最初的任务流；套用会替换当前画布，磁盘文件不动）'
    + '\n· 路径一律留空 ⇒ 给「项目文件夹」填一次，其余节点自动派生（单个节点填了就以它为准）'
    + '\n· 加模板只改 FLOW_TEMPLATES 一处');
  tplBtn.dataset.tpl = 'menu';
  tplBtn.addEventListener('click', () => {
    const r = tplBtn.getBoundingClientRect();
    showMenu(r.left, r.bottom + 6, FLOW_TEMPLATES.map(t => ({
      icon: '▤', label: t.name,
      tip: (t.hint || '') + '\n只载入最初的任务流；点一下套用（会替换当前画布，磁盘文件不动）',
      run: () => applyTemplate(t),
    })));
  });
  bar.appendChild(tplBtn);
  // 工具栏右边这行小字 = 分类统计（用户要的"让分类看得见"的第三处；另两处：＋菜单的小标题、卡片左侧 2px 色条）。
  // 数字是**按图里现在真有的节点**现数的（不是类型表的数量）⇒ 一眼看出这张图里内容/方式/工具/看板各几个。
  // 样式写 inline 而不是进 styles.css：本次只许动 renderers.js，这样点一次 ⟳ 就生效、不用重启 GUI。
  const catStat = el('span', 'flow-cat-stat', '');
  catStat.style.cssText = 'margin-left:2px;padding:2px 8px;border-radius:999px;border:1px solid var(--border);'
    + 'font-size:10.5px;line-height:1.6;color:var(--text-dim);white-space:nowrap;cursor:default;';
  catStat.title = '这张图里四类节点各几个（按角色分，不是按类型）：'
    + FLOW_CATS.map(c => '\n· ' + c.name + '：' + c.hint).join('')
    + '\n\n卡片左侧那条 2px 色条 = 类别色（' + FLOW_CATS.map(c => c.name + ' ' + flowCatColor(c)).join(' / ') + '）'
    + '\n工具栏左边四个按钮就是按这四类分开的（' + FLOW_ADD_ORDER.map(id => '＋ ' + flowCat(id).name).join(' / ') + '），各自只列自己那一类'
    + '\n加新类型只改 FLOW_TYPES 里的 cat 字段。';
  bar.appendChild(catStat);
  viewport.appendChild(bar);
  const hint = el('div', 'flow-hint', '拖动空白=平移 · 滚轮=缩放 · 「＋ 内容/方式/工具/看板节点 ▾」=按类选类型 · 拖 ● =连线（看落点自动定线型：右口=主线 / 下口=方式 / 上口=依据） · 右键线=改线型·删线 · 双击节点=打开/摊到预览');
  const stat = el('div', 'flow-stat', '');
  const toast = el('div', 'flow-toast', '');
  viewport.appendChild(hint);
  viewport.appendChild(stat);
  viewport.appendChild(toast);

  let toastTimer = null;
  function say(msg) {
    toast.textContent = msg;
    toast.classList.add('on');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.classList.remove('on'); toastTimer = null; }, 1600);
  }
  const save = () => flowSaveGraph(storeKey, g, snapDir);

  // ============ 多画布：清单 / 标签栏 / 切换 / 新建 / 改名 / 删除 ============
  // 契约与文件布局见本文件里"多画布"那段说明。三条铁律：
  //   ① 第 1 张（默认画布）key 永远是 baseKey，**不可删、不可改名**（会话侧就按它读快照）；
  //   ② 第 2/3 张 = baseKey + '.' + n，各自独立的 localStorage / 快照 / running 灯；
  //   ③ 清单**每次新建·切换·改名·删除**都重写两份（localStorage + 快照目录里那份 json）。
  const canvasViews = {};                              // 每张画布自己的平移缩放（切走时记下、切回来还原；不落盘）
  const canvasTabOf = (n) => canvases.list.filter((c) => c.n === n)[0] || null;
  // 标签栏重绘（标签最多 3 个 ⇒ 整条重建最省事；改名用的输入框只在 dblclick 期间存在，重建不会打断用户输入状态）
  function canvasTabsRender() {
    while (tabList.firstChild) tabList.removeChild(tabList.firstChild);
    canvases.list.forEach((c) => {
      const on = c.n === canvases.active;
      const t = el('div', 'flow-tab' + (on ? ' on' : ''));
      t.dataset.n = String(c.n);
      t.dataset.key = c.key;
      t.dataset.on = on ? '1' : '0';
      t.title = c.title + '（第 ' + c.n + ' 张）\n' + c.key
        + (on ? '\n★ 当前显示的就是这张' : '\n单击 = 切到这张（节点/连线/视图/运行灯都是它自己的）')
        + (c.n === 1 ? '\n默认画布：不可删、不可改名（会话侧按这个 key 读快照）' : '\n双击 = 改名 · 点 × = 删除');
      t.appendChild(el('span', 'flow-tab-name', c.title));
      if (c.n !== 1) {
        const x = el('button', 'flow-tab-x', '×');
        x.type = 'button';
        x.dataset.role = 'flow-canvas-del';
        x.title = '删除「' + c.title + '」（清掉 ' + c.key + ' 的 localStorage；磁盘快照留着，自己清）';
        x.addEventListener('mousedown', (ev) => ev.stopPropagation());
        x.addEventListener('click', (ev) => { ev.stopPropagation(); canvasRemove(c.n); });
        t.appendChild(x);
      }
      t.addEventListener('click', () => { if (c.n !== canvases.active) canvasActivate(c.n); });
      t.addEventListener('dblclick', (ev) => { ev.stopPropagation(); canvasRename(c.n); });
      tabList.appendChild(t);
    });
    const full = canvases.list.length >= FLOW_CANVAS_LIMIT;
    tabAdd.disabled = full;                            // 到上限：按钮禁用
    tabAdd.classList.toggle('off', full);
    tabAdd.dataset.full = full ? '1' : '0';
    tabAdd.title = full
      ? ('上限 ' + FLOW_CANVAS_LIMIT + ' 个：要新建就先删一张（非默认标签上的 ×）')
      : ('新建画布（现在 ' + canvases.list.length + '/' + FLOW_CANVAS_LIMIT + ' 张）：空图 + 一个「文案」种子节点'
        + '\n快捷键：标签双击改名 · 非默认标签有 × 可删');
    tabsInfo.textContent = '第 ' + canvases.active + ' / ' + canvases.list.length + ' 张（上限 ' + FLOW_CANVAS_LIMIT + '）';
  }
  // 清单落两份：localStorage（本机、同步、下次挂载先读它）+ 快照目录里的 json（会话侧唯一入口）。写完顺手重绘标签栏。
  function canvasManifestSave() {
    const json = JSON.stringify(canvases, null, 2);
    try { localStorage.setItem(canvasesKey, json); } catch (e) { wbWarn(e) }
    try { flowSnapWrite(baseKey, snapDir, 'canvases.json', json); } catch (e) { wbWarn(e) }
    canvasTabsRender();
  }
  // 切画布 / 新建 / 删掉当前那张 之后共用的"换图"动作：换 key → 读新图 → 停旧看门狗起新的 → 清 DOM → 重绘。
  //   ⚠ 顺序不能改：**先 save() 再换 storeKey**（否则这一张的改动会写进下一张的 key 里 = 串图）。
  function canvasSwapTo(n, viewInit) {
    storeKey = flowCanvasKeyOf(baseKey, n);
    g = flowLoadGraph(storeKey) || flowSeedGraph();
    const v = viewInit || canvasViews[n];
    view = v ? { x: v.x, y: v.y, k: v.k } : { x: 16, y: 44, k: 1 };
    sel = null;
    runIds = [];                                       // 旧那张的运行灯名单清掉（新那张由 pollRunning 按它的 running.json 重新点）
    nodeEls = {};
    while (world.firstChild) world.removeChild(world.firstChild);
    closeMenu(); closeBubble(); closeDialog();
    try { flowSnapWrite(storeKey, snapDir, 'mount.json', new Date().toISOString()); } catch (e) { wbWarn(e) }
    save();
    applyView(); render();
    setTimeout(function () { if (!disposed) { checkPaths(); pollNet(); pollRunning(); } }, 0);
  }
  // 切到第 n 张：**保存当前这张 → 换 storeKey → 重新读图 + render()**（用户要的"切回来不丢"）
  function canvasActivate(n) {
    const to = canvasTabOf(n);
    if (!to || n === canvases.active) return;
    const prevKey = storeKey;
    canvasViews[canvases.active] = { x: view.x, y: view.y, k: view.k };   // 记下当前这张的平移缩放
    save();                                                               // 当前这张先落盘（localStorage + 快照），切回来不丢
    canvases.active = n;
    watchDetach(prevKey);                                // ⛔ 旧 key 的看门狗先停，再建新的
    watchAttach(flowCanvasKeyOf(baseKey, n));
    canvasSwapTo(n);
    canvasManifestSave();                                // 清单（active 变了）+ 标签高亮
    say('已切到「' + to.title + '」（' + g.nodes.length + ' 个节点 · ' + storeKey + '）');
  }
  // 新建：新标签 = 空图 + 一份种子（flowSeedGraph，跟第一次打开画布同一份）；到上限就不给新建
  function canvasAdd() {
    if (canvases.list.length >= FLOW_CANVAS_LIMIT) {     // 双保险：按钮已置灰，这里再挡一次（脚本/键盘也进不来）
      say('上限 ' + FLOW_CANVAS_LIMIT + ' 个画布：要新建就先删一张（非默认标签上的 ×）');
      return;
    }
    let n = 0;
    for (let i = 2; i <= FLOW_CANVAS_LIMIT; i++) if (!canvasTabOf(i)) { n = i; break; }
    if (!n) return;
    const prevKey = storeKey;
    canvasViews[canvases.active] = { x: view.x, y: view.y, k: view.k };
    save();
    canvases.list.push({ n: n, key: flowCanvasKeyOf(baseKey, n), title: flowCanvasTitleOf(n) });
    canvases.list.sort((a, b) => a.n - b.n);
    canvases.active = n;
    watchDetach(prevKey);
    watchAttach(flowCanvasKeyOf(baseKey, n));
    canvasSwapTo(n, { x: 16, y: 44, k: 1 });             // 新画布从默认视口开始（fit 不调：种子就一个节点，居中看即可）
    canvasManifestSave();
    say('已新建「' + canvasTabOf(n).title + '」（空图 + 一个「文案」种子节点 · ' + storeKey + '）');
  }
  // 删除：默认画布不可删；删之前 confirm；删了清掉它的 localStorage 并重写清单（磁盘快照留着，由用户自己清）
  function canvasRemove(n) {
    const c = canvasTabOf(n);
    if (!c) return;
    if (n === 1) { say('默认画布不能删（会话侧就按 ' + baseKey + ' 读快照）'); return; }
    const left = canvases.list.filter((x) => x.n !== n);
    const snap = snapDir ? flowSnapFile(c.key, snapDir, 'json') : '';
    if (!window.confirm('删除画布「' + c.title + '」？\n\n'
      + '· 它的 localStorage（' + c.key + '）会被清掉 —— 这张图就没了；另外 ' + left.length + ' 张不受影响\n'
      + '· 磁盘上的快照' + (snap ? '（' + snap + '）' : '') + '**不删**：要清自己删\n'
      + '· 默认画布（' + baseKey + '）不动\n\n确定删除吗？')) return;
    const wasActive = canvases.active === n;
    const prevKey = storeKey;
    try { localStorage.removeItem(c.key); localStorage.removeItem(c.key + '.importedAt'); } catch (e) { wbWarn(e) }
    delete canvasViews[n];
    canvases.list = left;
    if (wasActive) {                                     // 删的是正在看的那张 ⇒ 切回第 1 张
      canvases.active = left[0].n;
      watchDetach(prevKey);
      watchAttach(flowCanvasKeyOf(baseKey, canvases.active));
      canvasSwapTo(canvases.active);
    }
    canvasManifestSave();
    say('已删除「' + c.title + '」' + (wasActive ? ('，已切回「' + canvasTabOf(canvases.active).title + '」') : ''));
  }
  // 改名（标签双击）：默认画布不许改（它的标题按契约就是「默认画布」）。
  //   ⚠ Electron 里 window.prompt 不可用 ⇒ 就地放一个 input（Enter 提交 / Esc 取消 / 失焦提交）。
  function canvasRename(n) {
    const c = canvasTabOf(n);
    if (!c) return;
    if (n === 1) { say('默认画布不可改名（第 1 张 = 会话侧读的那张，标题固定「默认画布」）'); return; }
    const tab = tabList.querySelector('.flow-tab[data-n="' + n + '"]');
    if (!tab || tab.querySelector('.flow-tab-edit')) return;   // 已经在改名了就别叠第二个输入框
    const nameEl = tab.querySelector('.flow-tab-name');
    const inp = document.createElement('input');
    inp.className = 'flow-tab-edit';
    inp.value = c.title;
    inp.maxLength = 20;
    if (nameEl) nameEl.style.display = 'none';
    tab.appendChild(inp);
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      const v = String(inp.value || '').trim();
      if (ok && v && v !== c.title) {
        c.title = v.slice(0, 20);
        canvasManifestSave();                            // 改名也重写清单（会话侧看的就是清单里的 title）
        say('已改名为「' + c.title + '」');
      } else canvasTabsRender();
    };
    inp.addEventListener('mousedown', (ev) => ev.stopPropagation());
    inp.addEventListener('dblclick', (ev) => ev.stopPropagation());
    inp.addEventListener('keydown', (ev) => {
      ev.stopPropagation();                              // 别让画布的 Delete/Backspace 快捷键顺手删节点
      if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
      else if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
    });
    inp.addEventListener('blur', () => finish(true));
    setTimeout(() => { try { inp.focus(); inp.select(); } catch (e) { wbWarn(e) } }, 0);
  }
  // 挂载时初始化标签栏：注入样式 + 写一份清单（**每次挂载都重写** ⇒ 会话侧随时读得到"有几张、看的是第几张"）
  function canvasInit() {
    ensureCanvasCss();
    canvasManifestSave();
  }
  const nodeById = (id) => {
    for (let i = 0; i < g.nodes.length; i++) if (g.nodes[i].id === id) return g.nodes[i];
    return null;
  };
  const nodeSize = (id) => {
    const d = nodeEls[id];
    return { w: d ? d.offsetWidth : 190, h: d ? d.offsetHeight : 74 };
  };
  function applyView() {
    world.style.transform = 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.k + ')';
    // 点阵背景不跟着 world 缩放（缩放的圆点会糊），改为手动对齐网格：位置随平移、间距随缩放
    const step = 20 * view.k;
    viewport.style.backgroundSize = step + 'px ' + step + 'px';
    viewport.style.backgroundPosition = (view.x % step) + 'px ' + (view.y % step) + 'px';
    drawWires();
  }
  // 画线（三种线型共用这一处，见 FLOW_WIRE_STYLE）：
  //   主线 = 粗实线 + 箭头 / 方式 = 细实线（紫，**不虚线**）+ 箭头 / 依据 = 虚线（中性灰）+ 箭头。
  // ★箭头只画在**被指向的那一端**★（用户原话"这个箭头是从哪里指向哪里就在哪里"）：尖端落在目标节点的
  //   端口锚点上、朝节点里指；起点端和线的中间一律不画（所以不用 SVG marker，见 flowArrowD 的注释）。
  function drawWires() {
    while (wireLayer.firstChild) wireLayer.removeChild(wireLayer.firstChild);
    g.edges.forEach(e => {
      const a = nodeById(e.from), b = nodeById(e.to);
      if (!a || !b || !nodeEls[e.from] || !nodeEls[e.to]) return;
      const sa = nodeSize(e.from), sb = nodeSize(e.to);
      // 世界坐标 → 屏幕坐标：连线这一层**不跟着 world 变换**（stroke 不会被缩放糊掉，
      // 也不用为了超出 world 的 0×0 盒子去做 overflow 命中测试），所以这里手动换算。
      const sd = (FLOW_DIRS[e.fs] && FLOW_DIRS[e.ts]) ? { fs: e.fs, ts: e.ts } : flowEdgeSides(a, sa, b, sb, flowType(b.type));
      const p1 = flowScreen(flowAnchor(a, sa, sd.fs), view);
      const p2 = flowScreen(flowAnchor(b, sb, sd.ts), view);
      const kind = flowWireKind(e, a, b);
      const st = flowWireStyle(kind);
      const on = !!(sel && sel.type === 'edge' && sel.id === e.id);
      // 颜色/线宽/虚线全部**写 inline**：一是探针能直接读到（styles.css 里那套老 .flow-wire 样式是黑历史），
      // 二是内联优先级最高、选中态（.on）改不了它们 ⇒ 选中改成"更粗 + 外发光"，颜色仍然一眼能认出是哪一型。
      const p = document.createElementNS(SVGNS, 'path');
      p.setAttribute('class', 'flow-wire flow-wire-' + kind + (on ? ' on' : ''));
      p.setAttribute('d', flowWireD(p1, p2));
      p.setAttribute('stroke', on ? '#e9eefc' : st.color);
      p.setAttribute('stroke-width', String(st.w + (on ? 1.2 : 0)));
      if (st.dash) p.setAttribute('stroke-dasharray', st.dash);
      p.dataset.kind = kind;
      p.dataset.from = e.from; p.dataset.to = e.to;
      p.dataset.fs = sd.fs; p.dataset.ts = sd.ts;
      if (on) p.style.filter = 'drop-shadow(0 0 4px ' + st.color + ')';
      p.addEventListener('mousedown', (ev) => {
        ev.stopPropagation();
        sel = { type: 'edge', id: e.id };
        render();
      });
      // 右键一条线 = 改线型 / 删线（用户要的"右键连线可以改类型或删除"）。
      // 右键也顺手把它选中：菜单点完要重画时，人还看得见自己刚才动的是哪条。
      p.addEventListener('contextmenu', (ev) => {
        ev.preventDefault(); ev.stopPropagation();
        sel = { type: 'edge', id: e.id };
        render();
        showMenu(ev.clientX, ev.clientY, edgeMenu(e, kind, a, b));
      });
      wireLayer.appendChild(p);
      // 箭头（只有在目标端这一个）：尺寸跟着线宽走（主线粗 ⇒ 箭头也大一号，远看一眼就能分清）
      const ar = document.createElementNS(SVGNS, 'path');
      ar.setAttribute('class', 'flow-arrow flow-arrow-' + kind);
      ar.setAttribute('d', flowArrowD(p2, 5 + st.w * 1.6, 3.2 + st.w * 0.7));
      ar.setAttribute('fill', on ? '#e9eefc' : st.color);
      ar.dataset.kind = kind;
      ar.dataset.to = e.to;            // ★箭头挂在谁身上★（探针就断言这一条：只出现在被指向的那一端）
      ar.dataset.side = sd.ts;
      ar.dataset.x = String(Math.round(p2.x)); ar.dataset.y = String(Math.round(p2.y));
      wireLayer.appendChild(ar);
      const dot = document.createElementNS(SVGNS, 'circle');
      dot.setAttribute('class', 'flow-wire-dot' + (on ? ' on' : ''));
      dot.setAttribute('cx', p2.x); dot.setAttribute('cy', p2.y); dot.setAttribute('r', 3.2);
      dot.setAttribute('fill', on ? '#e9eefc' : st.color);
      wireLayer.appendChild(dot);
    });
  }
  function makeNodeEl(n) {
    const d = el('div', 'flow-node');
    d.dataset.id = n.id;
    const head = el('div', 'flow-node-head');
    const ic = el('span', 'flow-node-icon', '');
    const ti = el('span', 'flow-node-title', '');
    head.appendChild(ic); head.appendChild(ti);
    // ★2026-09-27 卡片改版（用户原话：「内容卡片只显示标题以及对应的图片视频或者音频以及提示，
    //   文案内容卡片只显示标题以及提示。其他卡片也要美观」）★
    //   一张卡从上到下**只有这四行**：
    //     ① 标题行（图标 + 名字，12px/600，超出省略号）—— head
    //     ② 媒体位（video/image 有真文件 ⇒ 真缩略图/首帧；没有文件 ⇒ 一枚小而克制的类型徽标「视频 · MP4」）
    //        ⚠ 文案卡（type=text）与方式/工具/看板/文件夹卡**没有这一行**（整个不显示，卡片自然矮一截）
    //     ③ 提示行（**唯一一行**要求文字 = 第一句 ~40 字，见 flowHintOf；没有要求文字就整行不显示）
    //     ④ 状态行（状态点 + 文件/端口/待生成 —— 完成指示灯就长在这一行的点上，不能动）
    //   删掉的四行（.flow-node-note / -method / -plot / -seg）里的信息**一个都没丢**：
    //     · 描述 / 情节 / 要做什么 / 指令模板 / 默认干什么 —— 仍在右键「✎ 编辑节点」里，且整段进 d.title（悬停可见）；
    //     · 段落 / 起止秒 / 用途 / 格式 / 几步 —— 仍在 d.title 与「⧉ Markdown」导出里（导出走 flowFieldLines，没动）。
    //   为什么删：用户点名"卡片之间不要重复、同一个信息只出现一次"—— 旧卡片上"待生成"在副行和状态行各写了一遍，
    //     描述还占了 2 行 + 前 16 字一行（同一段话说三遍），卡片又高又糊。
    //   ⚠ 下面这些类名/属性**不许改**（改了就破既有能力）：`.flow-node-thumb`（updateThumb 按它找 + 视频首帧闸门）、
    //     `.flow-node-path/-dot/-file`（状态点 / 完成指示灯 / 端口探测）、`.flow-node-no`（主线角标）、
    //     `.flow-node-catbar`（左侧 2px 类色条）、`.flow-port-*`（四个接线口）、`data-id`（跑着灯的定位）。
    const md = el('div', 'flow-node-media', '');          // 媒体位（徽标宿主；有真图时让位给 .flow-node-thumb）
    md.style.cssText = 'display:none;margin:5px 0 0;line-height:0;';
    const bg = el('span', 'flow-node-badge', '');
    bg.style.cssText = 'display:inline-block;box-sizing:border-box;max-width:100%;padding:1px 7px;border-radius:999px;'
      + 'border:1px solid var(--border);background:rgba(127,140,170,.10);'
      + 'font-size:9.5px;line-height:15px;letter-spacing:.2px;color:var(--text-dim);'
      + 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
    md.appendChild(bg);
    // 真缩略图（图片类型 / 视频首帧）：用户要的"内容节点能预览"落到卡片上这一层。
    //   ⚠ 默认 display:none，只有 render() 确认"文件真的在 + 这个类型声明了 thumb"才显示并把图标换掉。
    const th = el('div', 'flow-node-thumb', '');
    th.style.cssText = 'display:none;margin:5px 0 1px;border-radius:4px;overflow:hidden;background:#0b0f18;'
      + 'line-height:0;pointer-events:none;';
    const hn = el('div', 'flow-node-hint', '');          // 提示行（一行；没有要求文字就整行不显示）
    hn.style.cssText = 'margin-top:3px;font-size:10.5px;line-height:1.35;color:var(--text-dim);'
      + 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:none;';
    const pt = el('div', 'flow-node-path');              // 最后一行：文件名/端口状态 + 状态点
    const pd = el('span', 'flow-node-dot', '·');
    const pf = el('span', 'flow-node-file', '');
    pt.appendChild(pd); pt.appendChild(pf);
    d.appendChild(head); d.appendChild(md); d.appendChild(th); d.appendChild(hn); d.appendChild(pt);
    // 编号角标（右上角）：主线（seq 连线）串起来的顺序 ① ② ③ —— 和「⧉ Markdown」导出**同一份编号**。
    //   为什么非要有：用户"顺序不靠眼睛数位置" ⇒ 卡片上直接写死号码，导出和画面对得上。
    //   不在主线上的节点不显示（display:none），比如挂在旁边的依据/素材。
    const no = el('span', 'flow-node-no', '');
    no.style.cssText = 'position:absolute;top:-7px;right:-7px;min-width:16px;height:16px;padding:0 3px;'
      + 'border-radius:9px;font-size:10px;font-weight:700;line-height:16px;text-align:center;'
      + 'color:#0b0f18;display:none;pointer-events:none;box-shadow:0 0 0 2px var(--bg-panel,#141a26);';
    d.appendChild(no);
    // 类别标记（"让分类看得见"的第二处）：卡片**内侧**左边一条 2px 色条。
    // 为什么放内侧：卡片外层那 3px 左边框早就给了"类型自己的颜色"（那个观感要保留），
    //   绝对定位的 left:0 是相对 padding box ⇒ 类色条落在边框里面，两种颜色并排、谁也不盖谁。
    // 颜色在 render() 里按 cat 刷（这里只建元素，和别的字段一样"建一次、之后只改内容"）。
    const cb = el('span', 'flow-node-catbar', '');
    cb.style.cssText = 'position:absolute;left:0;top:0;bottom:0;width:2px;border-radius:2px 0 0 2px;'
      + 'pointer-events:none;';
    d.appendChild(cb);
    // 接线口：这个类开在哪儿几个面由类型的 sides 决定（左右=老样子 / 上下 / 四面都开）。
    // ⚠ 每个口**既能拖出线、也能被接线**（不用再分"这是输入口那是输出口"）：
    //    拖出去时记下从哪个面出发，接上时记下落在哪个面 → 边存 fs/ts，画线按面取锚点。
    flowSides(flowType(n.type)).forEach(side => {
      // 保留老的 in/out 类名只是为了让老 CSS（左口灰、右口蓝）继续生效，不影响行为
      const role = (side === 'l' || side === 't') ? ' flow-port-in' : ' flow-port-out';
      const sp = el('span', 'flow-port flow-port-' + side + role);
      sp.dataset.side = side;
      sp.title = side === 't' ? '上口：往上/往下连都行（控制台一般接在工作台上方）'
        : side === 'b' ? '下口：从这里拖出去就能连线'
          : side === 'l' ? '左口：别的节点连过来的地方'
            : '右口：从这里拖到下一个节点就能连线';
      sp.addEventListener('mousedown', (ev) => {
        if (ev.button !== 0) return;
        ev.stopPropagation(); ev.preventDefault();
        dragWire = { from: n.id, side: side };
        tempWire.style.display = '';
        bindDrag();
      });
      d.appendChild(sp);
    });
    // 拖节点（按住节点任意处）= 移动；同时选中它
    d.addEventListener('mousedown', (ev) => {
      if (ev.button !== 0) return;
      ev.stopPropagation();
      sel = { type: 'node', id: n.id };
      render();
      d.classList.add('dragging');   // 拖动期间：过渡全停 + 悬浮那 2px 位移让位（见 styles.css 末尾追加段）
      dragMove = { n: n, mx: ev.clientX, my: ev.clientY, x0: n.x, y0: n.y, moved: false };
      bindDrag();
    });
    // 双击 = 把这个节点对应的东西摊到预览面板 / 打开软件 / 打开网页版窗口（四种 kind 都在这儿分叉，见 nodeTypeOpen）
    d.addEventListener('dblclick', (ev) => { ev.stopPropagation(); nodeTypeOpen(n); });
    // 右键 = 编辑 / 打开 / 删除（用户定的规矩：单击选中后再右击可以编辑节点）
    d.addEventListener('contextmenu', (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      sel = { type: 'node', id: n.id };
      render();
      showMenu(ev.clientX, ev.clientY, nodeMenu(n));
    });
    return d;
  }
  // 卡片缩略图 / 视频首帧（用户要的"内容节点能预览"落到卡片这一层）。
  //   三件事决定"到底出不出图"：① 类型声明了 `thumb`（图片 'image' / 视频 'video'）；
  //   ② 路径写了、而且 pathStat 说文件真在（不在就别去拉图，省得留一个破图位）；
  //   ③ 视频还要过 FLOW_VIDEO_THUMB_MAX 这道数量闸门（首帧是真解码，图上十几个就够卡 —— 见那个常量的注释）。
  //   ⚠ 只在"路径变了"时才重建元素：拖动/选中会反复 render，每次重造 <video> 就会反复解码、画面直闪。
  function updateThumb(d, n, k) {
    const host = d.querySelector('.flow-node-thumb');
    const ic = d.querySelector('.flow-node-icon');
    if (!host) return;
    const st = pathStat[n.path];
    const okFile = !!(n.path && st && st.exists && !st.isDir);
    let mode = (k.thumb && okFile) ? k.thumb : '';
    if (mode === 'video') { if (thumbBudget <= 0) mode = ''; else thumbBudget--; }
    const key = mode ? (mode + '|' + n.path) : '';
    // ★2026-09-27 卡片改版★ 媒体位里的那枚**类型徽标**（"视频 · MP4"）：没有真图时占住媒体位 ——
    //   用户点名"没有文件就显示一个小而克制的类型徽标，不要一大片空白"。
    //   ⚠ 只给内容类**真有媒体位**的卡（video / image / audio）：文案卡按用户要求只有标题 + 提示。
    //   ⚠ 这两句必须排在下面那个 `dataset.tk === key` 的提前 return **之前** —— 徽标不随 key 变
    //     （它只在"有没有真图"之间切），放后面的话切图那一次徽标就会留在屏幕上或该出的时候不出。
    const cat = flowCatOf(k);
    const canSlot = !!(cat.id === 'content' && k.id !== 'text');
    const ext = flowFmtExt(n, k);
    const bTxt = canSlot ? (k.name + (ext ? ' · ' + String(ext).toUpperCase() : '')) : '';
    const slotEl = d.querySelector('.flow-node-media');
    const bdgEl = d.querySelector('.flow-node-badge');
    if (slotEl) slotEl.style.display = (bTxt && !mode) ? '' : 'none';
    if (bdgEl) bdgEl.textContent = bTxt;
    if (host.dataset.tk === key) return;          // 没变化，一个字都不动（这就是"不闪"的关键）
    host.dataset.tk = key;
    while (host.firstChild) host.removeChild(host.firstChild);
    if (ic) ic.style.display = mode ? 'none' : '';   // 有图就不摆图标（图标是"读不到图"时的兜底）
    if (!mode) { host.style.display = 'none'; return; }
    const url = flowFileUrl(n.path);
    // 图/首帧读不出来（文件坏了 / 编码浏览器不认 / 路径失效）时：藏掉媒体位、退回类型徽标
    //   —— ★用户点名的"不要一大片空白"★，这里是最容易漏的一条路：以前只把图标还原，媒体位是空的。
    const kill = () => {
      host.style.display = 'none'; host.dataset.tk = ''; if (ic) ic.style.display = '';
      if (slotEl && bTxt) slotEl.style.display = '';
    };
    if (mode === 'image') {
      const im = el('img', 'flow-node-thumb-img');
      im.alt = ''; im.loading = 'lazy';
      im.style.cssText = 'display:block;width:100%;height:84px;object-fit:cover;';
      im.onerror = kill;                          // 图坏了不留空位，退回图标
      im.src = url;                               // src 最后设：先挂 onerror 再给地址，免得瞬间失败接不住
      host.appendChild(im);
    } else {
      const vd = el('video', 'flow-node-thumb-video');
      vd.muted = true; vd.preload = 'metadata'; vd.playsInline = true;
      vd.style.cssText = 'display:block;width:100%;height:84px;object-fit:cover;background:#000;';
      // 只写 preload="metadata" 时常常只拿到时长、不出画面 ⇒ 元数据到了再跳到 0.1s，逼出第一帧
      vd.addEventListener('loadedmetadata', () => { try { vd.currentTime = 0.1; } catch (e) { wbWarn(e) } });
      vd.onerror = kill;
      vd.src = url;
      host.appendChild(vd);
    }
    host.style.display = '';
  }
  // 卡片"活起来"的三样（用户要的"节点卡片要生动"）：① 鼠标悬浮 = 抬起来一点 + 描边换成类别色；
  //   ② 选中 = 同色发光（.flow-node.on 的发光在 styles.css 追加段里，用 --fc 变量取类别色）；
  //   ③ 拖节点时不加过渡（加了会跟手迟滞）⇒ 悬浮才挂 transition，离开就摘掉。
  function bindNodeHover(d) {
    if (d.dataset.hover === '1') return;          // 只挂一次（卡片是复用的）
    d.dataset.hover = '1';
    // 抬起来 = 在这份基础 transform（dataset.tf，现在是空串）后面追一句 translateY。
    //   ⚠ 这里**只许碰 transform**：位置在 left/top 上（见 render 的注释）——
    //   改前位置和动效共用 transform，拖完一移开鼠标就被 mouseleave 按旧值拉回拖动前的位置 = "乱跳"。
    //   为什么不写进 CSS 的 :hover：这串是内联的，CSS 里再写 transform 会被内联压掉。
    //   两个都要判 dragMove：拖动中让位（.dragging 还会把 transform 压成 none），别跟正在拖的卡片抢。
    d.addEventListener('mouseenter', () => { if (dragMove) return; d.style.transform = (d.dataset.tf || '') + ' translateY(-2px)'; d.classList.add('hover'); });
    d.addEventListener('mouseleave', () => { if (dragMove) return; d.classList.remove('hover'); d.style.transform = d.dataset.tf || ''; });
  }
  function render() {
    thumbBudget = FLOW_VIDEO_THUMB_MAX;           // 每帧重置视频首帧名额（谁先渲染谁先占）
    // ★2026-09-27★ 项目文件夹继承：每帧核一次 —— 「项目文件夹」填/改了，就把路径**写实**进各产物节点的「存到文件夹」
    //   （用户原话：填了项目文件夹，其他要生成路径文件的节点**自动为项目文件夹**；单个节点也能手改）。
    //   真的改动了才存盘（平时这一句零开销）；写盘走 flowSaveGraph 而不是 save()，免得依赖 const save 的初始化顺序。
    {
      const fdn = g.nodes.filter(x => x.type === 'folder')[0];
      if (flowSyncProjDir(g.nodes, fdn)) { try { flowSaveGraph(storeKey, g, snapDir); } catch (e) { wbWarn(e) } }
    }
    // 主线编号：先按 seq 连线把顺序算出来（卡片的角标和「⧉ Markdown」导出共用这一份，见 flowSeqOrder）
    const seqOrder = flowSeqOrder(g);
    const seqNo = {};
    seqOrder.forEach((id, i) => { seqNo[id] = flowNum(i); });
    // 节点：先增改、再删（复用 DOM，拖动时不会重建）
    const seen = {};
    g.nodes.forEach(n => {
      seen[n.id] = true;
      let d = nodeEls[n.id];
      if (!d) { d = makeNodeEl(n); nodeEls[n.id] = d; world.appendChild(d); bindNodeHover(d); }
      const k = flowType(n.type);
      d.dataset.type = n.type;
      // ★位置只写 left/top（相对 .flow-world），transform 只留给悬浮动效★
      //   两件事写同一个属性 = "拖动乱跳"的真因（见 bindNodeHover / onDragMove 的注释，2026-09-21 修）。
      d.style.left = n.x + 'px';
      d.style.top = n.y + 'px';
      d.dataset.tf = '';                           // 悬浮"抬起来"叠在这串后面（位置已不在 transform 上 ⇒ 恒为空）
      d.dataset.id = n.id;                         // ★「正在跑」的闪烁靠它找节点（见 pollRunning）
      // ★2026-09-27 用户点名：「哪一步在执行，哪一步就要有信号」★
      //   以前只靠 pollRunning 每 2 秒贴 `.run` ⇒ 面板一重建/一 dispose（导入、切场景、热重载、另一个窗口的旧实例）
      //   灯就再也不亮。现在**重绘时也认一次**：图里存着 running 名单（`g.running`，由 _标记运行.mjs 同步写进快照）
      //   ⇒ 任何一次 render 都会把灯带上，跟轮询在不在跑无关。
      if (g && Array.isArray(g.running) && g.running.indexOf(String(n.id)) >= 0) d.classList.add('run');
      d.style.borderLeftColor = flowCatColor(k);
      const cat = flowCatOf(k);
      d.style.setProperty('--fc', flowCatColor(cat));      // 悬浮描边 / 选中发光都取这个类别色
      // 图标位：有官网图标（k.img）就放 <img>，没有就放单字；图挂了自动退回单字（见 flowIconInto）
      flowIconInto(d.querySelector('.flow-node-icon'), k);
      d.querySelector('.flow-node-title').textContent = n.name || k.newName;
      const nt = d.querySelector('.flow-node-note');
      if (nt) nt.style.display = 'none';           // 旧的多行正文（老实例/热重载残留）一律不显示
      // ★2026-09-27 卡片改版★ 卡片上只刷两样（标题上一行已经写了）：**提示行** + **状态行**。
      //   提示行 = 该节点「要求文字」的**第一句**（flowHintOf / flowReqText），全类型一套口径：
      //     内容卡 = 情节 / 描述；方式卡 = 要做什么 / 指令模板；工具卡 = 默认干什么；预设卡 = 指令模板。
      //     **文案卡（type=text）就只有标题 + 提示**（用户点名"正文一律不显示"）—— 所以这里没有按类型分叉。
      //     ⚠ 唯一的例外是「项目文件夹」：用户点名"文件夹=路径一行" ⇒ 不印提示（状态行里就是那条路径）。
      //   段落/起止秒/用途/格式/几步、以及方式（谁把它做出来）不再印在卡片上（用户要"同一个信息只出现一次"、
      //   卡片不许又高又糊）—— 它们全部留在 d.title（悬停看全文）和「⧉ Markdown」导出里，一个字都没丢。
      const reqTxt = (k.kind === 'dir') ? '' : flowReqText(n, k);
      const hintTxt = flowHintOf(reqTxt);
      const hn = d.querySelector('.flow-node-hint');
      hn.textContent = hintTxt;
      hn.style.display = hintTxt ? '' : 'none';
      hn.title = hintTxt ? ('要求（卡片只印第一句，全文见下）：\n' + String(reqTxt)) : '';
      // 最后一行：这个节点对应的"东西"现在什么样。三种问法（另有一种没有状态点，见 nodeStatus）：
      //   文件类（文案/视频/HTML/剪映/OBS）= 文件在不在：· 没填 / … 查中 / ✓ 在 / ⚠ 找不到
      //   网页类（控制台/工作台）= 端口通不通：● 绿=在跑 / ● 红=没运作（用户点名的"运行绿点、没运作红点"）
      //   网页版 AI（5 个免费站）= **不查**（它没有真实文件/地址），只写"双击打开"
      const st = nodeStatus(n, k);
      const dot = d.querySelector('.flow-node-dot');
      dot.textContent = st.dot;
      dot.className = 'flow-node-dot ' + st.cls + (st.live ? ' live' : '');
      const pf = d.querySelector('.flow-node-file');
      pf.textContent = st.text;
      pf.classList.toggle('none', !st.has);
      // 类别标记：色条按 cat 刷；颜色/说明都从 FLOW_CATS 现取（以后加类型不用动这里）
      d.querySelector('.flow-node-catbar').style.background = flowCatColor(cat);
      // 方式链（★从连线现算★，2026-09-26 用户点名改：那个是靠连线得到的）：落在本节点上的**方式线（how）**
      //   来源 = 谁把它做出来（flowHowChain 按 x 从左到右排）。2026-09-27 起不再单独占卡片一行（用户要卡片清爽），
      //   改为进 d.title —— 连线本身在画布上看得见，文字版在这一处 + 导出里那份都还在。
      const howChain = flowHowChain(g, n.id);
      const howNm = x => (x.name || flowType(x.type).newName);
      const howTxt = howChain.length ? ('→ 用 ' + howChain.map(howNm).join(' → ')) : '';
      updateThumb(d, n, k);                        // 媒体位：真缩略图 / 视频首帧 / 没有文件时的类型徽标
      // 主线编号角标：不在主线上（seqOrder 里没有）就不显示
      const no = d.querySelector('.flow-node-no');
      const nn = seqNo[n.id] || '';
      no.textContent = nn;
      no.style.display = nn ? '' : 'none';
      no.style.background = flowCatColor(cat);
      no.title = nn ? ('主线第 ' + nn + ' 段（按主线的顺序，和「⧉ Markdown」导出里那个号一致）') : '';
      // 悬停看全文（卡片上被"只印第一句 / 只印一行"省掉的东西，全在这儿找回来）：
      //   要求全文（描述/情节/要做什么/指令/默认干什么，一节一行）+ 关键字段一行（段落·秒数·用途·几步）+ 方式链。
      //   ⚠ 这一段就是"卡片变干净了但信息没丢"的兜底，别省。
      const subTxt = flowSubLine(n, k);
      const tlTxt = flowAiLines(n, k).map(x => x.label + '：' + x.text).join('\n');
      d.title = (n.name || k.newName)
        + (n.desc && flowAiLines(n, k).every(x => x.key !== 'desc') ? '\n' + String(n.desc) : '')
        + (tlTxt ? '\n' + tlTxt : '')
        + (subTxt ? '\n' + subTxt : '')
        + (howTxt ? '\n' + howTxt : '')
        + '\n' + st.tip
        + '\n分类：' + cat.name + '（' + cat.id + '）—— ' + cat.hint
        + '\n类型：' + k.name + '（' + k.id + '）'
        + '\n接线口：' + flowSides(k).map(s => ({ l: '左', r: '右', t: '上', b: '下' }[s])).join(' / ')
        + '（右=主线出 / 左=主线入 / 下=方式 / 上=依据）'
        + '\n双击：' + (k.kind === 'file' ? '在预览面板里打开这个文件'
          : k.kind === 'url' ? '在预览面板里打开这个页面'
            : k.kind === 'webai' ? '打开顶栏那个同款的免费网页版窗口（同一个登录态，不花 API token）'
              : k.kind === 'preset' ? '把这套做法摊到预览面板（步骤清单 + 指令模板，只读）'
                : '直接打开这个软件');
      d.classList.toggle('on', !!(sel && sel.type === 'node' && sel.id === n.id));
    });
    Object.keys(nodeEls).forEach(id => {
      if (!seen[id]) { try { world.removeChild(nodeEls[id]); } catch (e) { wbWarn(e) } delete nodeEls[id]; }
    });
    drawWires();
    stat.textContent = '节点 ' + g.nodes.length + ' · 连线 ' + g.edges.length + ' · ' + Math.round(view.k * 100) + '%';
    renderCatStat();
  }
  // 工具栏右边那行分类统计：「内容 3 · 方式 2 · 工具 8 · 看板 1」（名字去掉"节点"二字，短；数字按图里现有节点数）
  function renderCatStat() {
    const cnt = {};
    g.nodes.forEach(n => {
      const c = flowCatOf(flowType(n.type)).id;
      cnt[c] = (cnt[c] || 0) + 1;
    });
    catStat.textContent = FLOW_CATS.map(c => c.name.replace('节点', '') + ' ' + (cnt[c.id] || 0)).join(' · ');
  }
  // 第三行 + 状态点的内容（按类型分几种问法，见 render 里的注释）
  function nodeStatus(n, k) {
    // 网页版 AI 节点：**没有真实文件/地址**（用户点名"不要给它文件状态点"）⇒
    // 状态点留空，第三行只写它是干什么的（不然那一行会是"未设路径（右键编辑）"，误导人）。
    if (k.kind === 'webai') {
      return {
        dot: '', cls: 'none', has: true,
        text: '免费网页版 · 双击打开',
        tip: '顶栏同款窗口（站点 key：' + (k.webaiKey || '？') + '）：同一个登录态、不花 API token'
      };
    }
    // 项目文件夹节点（kind:'dir'）：它自己**就是**一个文件夹 ⇒ 第三行写"双击打开"，**不做文件 stat**
    //   （拿目录去 stat 只会报"找不到"，反而误导人）。
    if (k.kind === 'dir') {
      const dp = String(n.path || '').trim();
      return {
        dot: dp ? '●' : '·', cls: dp ? 'ok' : 'none', has: true,
        text: dp ? ('双击打开 · ' + dp) : '还没填文件夹路径（右键「✎ 编辑节点」）',
        tip: dp ? ('双击用资源管理器打开：' + dp) : '把文件夹路径填上（写到文件夹本身，例：<资料库>'
      };
    }
    // 固定流程预设节点：也**没有文件/地址**（它的"内容"就是那几行步骤）⇒ 同 webai 的处理，
    // 第三行写"双击摊开这套做法 + 几步"，让人一眼知道它是什么、点下去会发生什么。
    if (k.kind === 'preset') {
      const cnt = flowPresetSteps(n.steps).length;
      return {
        dot: '', cls: 'none', has: true,
        text: '预设 · ' + (cnt ? cnt + ' 步' : '还没写步骤') + ' · 双击预览',
        tip: '固定流程预设：' + (cnt ? cnt + ' 步做法' : '还没写步骤（右键编辑）')
          + '\n预览形式：' + (String(n.preview || 'text') === 'canvas' ? '流程图小图' : '文字说明')
      };
    }
    const net = !!(k.kind === 'url' && k.probe);
    // ★素材性质=待生成（2026-09-23 第七轮 + 修正）：这个节点还没文件、也不该报"没填路径"红点 ——
    //   它的"目标"是生成一个文件，状态点改显示「◎ 待生成 → 存到 <文件名>」（文件名没填则提示补）。
    if (String(n.mode || '').trim() === FLOW_MODE_GEN) {
      const f = String(n.fname || '').trim();
      const seg = flowDirSeg(flowDirOf(n)) || f;
      return {
        dot: '◎', cls: 'gen', has: true,
        text: '待生成 → 存到 ' + (seg || '（还没填）'),
        tip: '素材性质：待生成 → 存到文件夹'
          + (String(flowDirOf(n)).trim() ? '\n存到文件夹：' + flowDirOf(n) + (String(n.dir || '').trim() ? '' : '（跟随项目文件夹）') : '')
          + (f ? '\n生成的文件名：' + f + (flowFmtExt(n, k) ? '.' + flowFmtExt(n, k) : '') + '（格式：' + (String(n.format || '').trim() || '默认') + '）' : '\n⚠ 还没填生成的文件名（右键编辑 → 「生成的文件名」）')
      };
    }
    // ★2026-09-27 卡片改版（顺手修的一处"卡片在说假话"）★
    //   节点自己没填路径时，**退回类型表里那个默认目标**（工具类都有：剪映/OBS=桌面快捷方式、控制台/工作台=本机地址）。
    //   为什么必须退回：① 建节点时 addNode 本来就把 `t.path || t.url` 抄到节点上了，老图/模板里常见是空的；
    //   ② 双击（nodeTypeOpen）走的**就是这个兜底** ⇒ 卡片写"未设程序"、双击却能打开，两处自相矛盾。
    //   ⚠ 只影响"节点空 + 类型有默认"的那几种（剪映/OBS/控制台/工作台）；产物节点没有类型级 path，行为一个没变。
    const nPath = String(n.path || '').trim() || String(k.path || k.url || '').trim();
    if (nPath === '') {
      return net
        ? { dot: '●', cls: 'err', live: true, has: true, text: '没填地址（右键编辑）', tip: '地址：' + (k.url || '（还没填）') }
        : { dot: '·', cls: 'none', has: false, text: k.kind === 'file' ? '未设路径（右键编辑）' : '未设程序（右键编辑）', tip: '目标：（还没填）' };
    }
    if (net) {
      // 探哪个口：优先按节点自己填的地址算（用户改了地址就得探新的），算不出来才用类型的默认口
      const pp = flowUrlPort(nPath) || k.probe;
      const s = netStat[pp.host + ':' + pp.port];
      if (!s) return { dot: '●', cls: 'wait', live: true, has: true, text: '正在看端口 ' + pp.port + '…', tip: '地址：' + nPath };
      if (s.noApi) return { dot: '●', cls: 'wait', live: true, has: true, text: '要重启一次 GUI 才能看状态', tip: '地址：' + nPath };
      return {
        dot: '●', cls: s.open ? 'ok' : 'err', live: true, has: true,
        text: (s.open ? '在跑' : '没运作') + '（端口 ' + pp.port + '）',
        tip: '地址：' + nPath + '\n端口 ' + pp.port + '：' + (s.open ? '通（在跑）' : '不通（没运作）')
      };
    }
    const stt = pathStat[nPath];
    return {
      dot: !stt ? '…' : (stt.exists && !stt.isDir ? '✓' : '⚠'),
      cls: !stt ? 'wait' : (stt.exists && !stt.isDir ? ' ok' : ' bad'),
      has: true,
      text: flowPathParts(nPath).file,
      tip: (k.kind === 'app' ? '程序：' : '文件：') + nPath
        + (String(n.path || '').trim() ? '' : '（节点没填，用的是类型默认目标）')
        + (stt ? (stt.exists ? (stt.isDir ? '\n⚠ 这是个文件夹' : '\n✓ 在，' + fmtSize(stt.size || 0)) : '\n⚠ 找不到') : '')
    };
  }
  const toWorld = (cx, cy) => {
    const r = viewport.getBoundingClientRect();
    return { x: (cx - r.left - view.x) / view.k, y: (cy - r.top - view.y) / view.k };
  };
  // 拖动期间才挂 window 监听（不拖动就一个监听都没有，避免长驻监听互相打架）
  function bindDrag() {
    window.addEventListener('mousemove', onDragMove);
    window.addEventListener('mouseup', onDragUp);
  }
  function unbindDrag() {
    window.removeEventListener('mousemove', onDragMove);
    window.removeEventListener('mouseup', onDragUp);
  }
  function onDragMove(ev) {
    if (dragMove) {
      const dx = (ev.clientX - dragMove.mx) / view.k, dy = (ev.clientY - dragMove.my) / view.k;
      if (!dragMove.moved && Math.abs(dx) + Math.abs(dy) < 1.5) return;   // 手抖不算拖动
      dragMove.moved = true;
      dragMove.n.x = Math.round(dragMove.x0 + dx);
      dragMove.n.y = Math.round(dragMove.y0 + dy);
      const d = nodeEls[dragMove.n.id];
      // 位移 = 起手记下的逻辑坐标 + 鼠标位移（统一除以画布缩放），**直接写 left/top**：
      //   跟 render() 同一个属性、同一个数据来源 ⇒ 谁后写都是同一个值，不会互相打架。
      //   ⚠ 这里绝不碰 transform（那是悬浮动效的地盘；改前两边一起写，松手/移开就会跳回去）。
      if (d) { d.style.left = dragMove.n.x + 'px'; d.style.top = dragMove.n.y + 'px'; }
      drawWires();
    } else if (dragPan) {
      view.x = dragPan.vx + (ev.clientX - dragPan.mx);
      view.y = dragPan.vy + (ev.clientY - dragPan.my);
      applyView();
    } else if (dragWire) {
      const a = nodeById(dragWire.from);
      const d = nodeEls[dragWire.from];
      if (!a || !d) return;
      const s = nodeSize(dragWire.from);
      // 拖着的那头：从这个节点的"出发面"长出去（从下口拖就从下面长）
      const p1 = flowScreen(flowAnchor(a, s, dragWire.side), view);
      const t = toWorld(ev.clientX, ev.clientY);
      // 另一头跟着鼠标：方向给 0，贝塞尔就自然收在指针上
      const p2 = { x: t.x * view.k + view.x, y: t.y * view.k + view.y, dx: 0, dy: 0 };
      tempWire.setAttribute('d', flowWireD(p1, p2));
      // 悬停高亮目标节点的接线口（四面都要亮，不再是只亮左口）
      const over = hitTest(ev.clientX, ev.clientY);
      Object.keys(nodeEls).forEach(id => {
        const hot = !!(over && over.id === id && id !== dragWire.from);
        nodeEls[id].querySelectorAll('.flow-port').forEach(sp => {
          sp.classList.toggle('hot', hot && (!over.side || sp.dataset.side === over.side));
        });
      });
    }
  }
  function onDragUp(ev) {
    if (dragMove) {
      // 收尾：摘 .dragging 的同时把"按住之前那一刻的悬浮抬起"也一起清掉。
      //   不清的话：mouseenter 早先写下的 translateY(-2px) 一直留在内联样式里，
      //   摘掉 .dragging 的一瞬间它会重新生效 ⇒ 松手时卡片弹起 2px（肉眼可见的小跳）。
      //   松手后卡片就平贴在拖到的位置；指针移开再悬停回来，悬浮动效照旧（见 bindNodeHover）。
      const d0 = nodeEls[dragMove.n.id];
      if (d0) { d0.classList.remove('dragging'); d0.classList.remove('hover'); d0.style.transform = d0.dataset.tf || ''; }
      if (dragMove.moved) save();
      dragMove = null;
    } else if (dragPan) {
      dragPan = null;
    } else if (dragWire) {
      const hit = hitTest(ev.clientX, ev.clientY);
      const from = dragWire.from, fSide = dragWire.side;
      dragWire = null;
      tempWire.style.display = 'none';
      Object.keys(nodeEls).forEach(id => {
        nodeEls[id].querySelectorAll('.flow-port').forEach(sp => sp.classList.remove('hot'));
      });
      const target = hit ? hit.id : null;
      if (target && target !== from) {
        const dup = g.edges.some(e => e.from === from && e.to === target);
        if (dup) say('这两个节点已经连过了');
        else {
          // 落在哪个口就从哪个口进；落在节点身上（没对准口）就按两边相对位置自动选面
          // ⚠ 自动选面只在"目标类型真有的口"里挑（flowEdgeSides 的第三个参数）——
          //   工具/方式类只有上下口，老算法会把线落到它的左边，箭头贴在一条没有口的边上，像坏了。
          const a = nodeById(from), b = nodeById(target);
          const auto = flowEdgeSides(a, nodeSize(from), b, nodeSize(target), flowType(b.type));
          const ts = hit.side || auto.ts;
          // ★落点自动定线型★（右口=主线 / 下口=方式 / 上口=依据）+ 把用户的这回手势**记进边**：
          //   这是"用户刚画的一条线"，不是对老图的推断 ⇒ 写进 localStorage 是应该的（推断才不许写回）。
          const kind = flowKindFromSide(ts);
          const e = { id: 'e' + Date.now().toString(36) + (seq++), from: from, to: target, fs: fSide || auto.fs, ts: ts, kind: kind };
          g.edges.push(e);
          save(); render();
          say('已连线 → ' + ((nodeById(target) || {}).name || '节点') + '（' + flowWireName(kind) + '线）');
          // 判完弹一个小气泡让人一键改成另两种（用户："判完弹一个小气泡让我一键改成另两种"）。
          //   气泡里点过 = 用户说了算 ⇒ 写进 e.kind；不点它就一直用落点判出来的那个。
          showKindBubble(ev.clientX, ev.clientY, e, b);
        }
      }
    }
    unbindDrag();
  }
  // 鼠标底下是哪个节点、压在哪个接线口上（压不到口就 side=''）
  function hitTest(cx, cy) {
    try {
      const e = document.elementFromPoint(cx, cy);
      if (!e || !e.closest) return null;
      const n = e.closest('.flow-node');
      if (!n) return null;
      const sp = e.classList && e.classList.contains('flow-port') ? e : e.closest('.flow-port');
      const m = sp ? /flow-port-([lrtb])\b/.exec(sp.className || '') : null;
      return { id: n.dataset.id, side: m ? m[1] : '' };
    } catch (err) { return null; }
  }
  function nodeUnder(cx, cy) {
    const h = hitTest(cx, cy);
    return h ? h.id : null;
  }
  // ---- 端口状态：控制台/工作台这类"本机网页"节点，定时看端口通不通 ----
  // 为什么要有它：用户点名"运行的时候加一个绿点表示状态，红点是未运作"。工作流在 ComfyUI 那边跑，
  // 宿主看不到它的内部状态，但"这个服务起没起"完全能看出来 —— 端口连得上就是绿的。
  // 一轮一个口最多探一次（去重），一轮没探完不发下一轮（netBusy），面板销毁时把定时器清掉。
  function netTargets() {
    const out = [];
    g.nodes.forEach(n => {
      const k = flowType(n.type);
      if (k.kind !== 'url' || !k.probe || !n.path) return;
      const pp = flowUrlPort(n.path) || k.probe;
      const key = pp.host + ':' + pp.port;
      if (out.indexOf(key) < 0) out.push(key);
    });
    return out;
  }
  async function pollNet() {
    const list = netTargets();
    if (!list.length || netBusy || disposed) return 0;
    const N = window.app && window.app.net;
    if (!N || !N.probe) {   // 主进程还是旧的（没重启过 GUI）：老实说，别假装是红的
      list.forEach(key => { netStat[key] = { open: false, noApi: true, at: Date.now() }; });
      render();
      return 0;
    }
    netBusy = true;
    let n = 0;
    for (let i = 0; i < list.length; i++) {
      const parts = list[i].split(':');
      let r = null;
      try { r = await N.probe(parts[0], Number(parts[1]), 1200); } catch (e) { r = null; }
      if (disposed) { netBusy = false; return n; }
      netStat[list[i]] = { open: !!(r && r.open), at: Date.now() };
      n++;
    }
    netBusy = false;
    if (!disposed) render();
    return n;
  }
  // ---- 节点对应的"真实东西"：双击 = 摊到预览面板 / 打开软件 ----
  const revealPath = (p) => {
    const A = window.app && window.app.app;
    if (A && A.revealPath) A.revealPath(p);
  };
  function launchApp(n, k) {
    const A = window.app && window.app.app;
    const p = String(n.path || k.path || '').trim();
    if (!p) { say('这个节点还没设程序路径 —— 右键「✎ 编辑节点」填一个'); openDialog(n); return; }
    if (!A || !A.openPath) { say('打不开：这台 GUI 还没重启过（宿主接口是新的）'); return; }
    A.openPath(p);
    say('已打开：' + flowPathParts(p).file + '（不做预览，它只是流程里的一环）');
  }
  // ---- 网页版 AI 节点（kind:'webai'）：双击 = 打开顶栏那排图标背后的同一个浮动窗口 ----
  // 为什么"复用顶栏那一个函数"而不是在画布这节另写一份：那个窗口连 webview 分区/登录态/释放内存
  // 都在顶栏那一节里管着，画布再建一份就是两套登录态、两份 guest 内存。所以顶栏那节在函数定义完
  // 之后**导出了一行** `window.__kunWebAiOpen`（见本文件 WEB_AI 那节末尾的注释），这里只调它。
  function openWebAi(n, k) {
    const key = String(k.webaiKey || '');
    const open = window.__kunWebAiOpen;
    if (typeof open !== 'function') {
      // 别静默失败：用户看到这句话就知道点一下标题栏的 ⟳ 就好（不需要重启 GUI）
      say('打不开：顶栏那套网页版窗口还没挂上（点一下标题栏的 ⟳ 重跑渲染器就好）');
      return;
    }
    let ok = false;
    try { ok = open(key, true) !== false; } catch (e) { ok = false; }
    if (!ok) { say('打不开：顶栏站点表里没有「' + key + '」这个 key（类型表里 webaiKey 要和 WEB_AI 一致）'); return; }
    // forceShow=true：已经开着就只是提到最前面，不会把它收起来（用户说的是"双击打开"）
    say('已打开「' + (n.name || k.name) + '」网页版窗口（同一个登录态，不花 API token）');
  }
  function nodeTypeOpen(n) {
    const k = flowType(n.type);
    if (k.kind === 'webai') { openWebAi(n, k); return; }   // 5 个免费网页版 AI：打开顶栏那个同款窗口
    if (k.kind === 'app') { launchApp(n, k); return; }     // 剪映 / OBS：直接开软件
    // ★2026-09-26★ 项目文件夹（kind:'dir'）：双击 = **直接用资源管理器打开这个文件夹**
    //   （不是"摊到预览面板"—— 文件夹在预览面板里没有意义）。排在下面那道"没填路径"检查**前面**，
    //   因为它要自己说清"这一栏该填文件夹、不是文件"。
    if (k.kind === 'dir') {
      const dp = String(n.path || '').trim();
      if (!dp) { say('这个项目文件夹节点还没填路径 —— 右键「✎ 编辑节点」填一个（写到**文件夹本身**，例：<资料库>'); openDialog(n); return; }
      // ★2026-09-26★ 用户点名："项目文件夹双击在预览里显示，内容文件视频和图片都要显示出来，
      //   然后双击具体的图片或者视频要播放展示" ⇒ **优先摊到预览面板**（列出文件夹内容、图片/视频带缩略图、
      //   双击就在面板里看/播）；这个场景没有预览面板时，才退回"直接用资源管理器打开"。
      const VP = flowFindView(previewId);
      if (VP) {
        VP.show({ kind: 'dir', path: dp, title: n.name || k.name, from: '流程画布' });
        say('预览面板里摊开这个文件夹：' + dp);
        return;
      }
      const A = window.app && window.app.app;
      if (A && A.openPath) { A.openPath(dp); say('这个场景没有预览面板 ⇒ 已用资源管理器打开：' + dp); return; }
      say('打不开：这个场景没有预览面板，宿主也没有打开能力');
      return;
    }
    // 固定流程预设**排在"没填路径"那道检查前面**：它本来就没有路径，
    //   放到后面就会先被"还没填文件路径"拦下来（这个顺序踩过一次，别再换回来）。
    if (k.kind === 'preset') {
      const VP = flowFindView(previewId);
      if (!VP) { say('这个场景里没有预览面板（场景 json 里给画布配 viewPanel 指过去）'); return; }
      openPreset(n, k, VP);
      return;
    }
    const p = String(n.path || '').trim();
    if (!p) {
      // ★2026-09-26：待生成的节点**故意**没有路径（要等生成出来才有）—— 别再说"还没填文件路径"（那句话是错的），
      //   直接说清楚"怎么才能预览到它"（用户点名要给 html 方式节点加"待生成"+可预览）。
      if (String(n.mode || '').trim() === FLOW_MODE_GEN) {
        say('这个节点是「待生成」：现在还没有文件可预览 —— 生成好之后把素材性质改回「' + FLOW_MODE_REF + '」并填上路径，就能双击预览');
        openDialog(n);
        return;
      }
      say(k.kind === 'url' ? '这个节点还没填地址 —— 右键「✎ 编辑节点」' : '这个节点还没填文件路径 —— 右键「✎ 编辑节点」填一个');
      openDialog(n);
      return;
    }
    const V = flowFindView(previewId);
    if (!V) { say('这个场景里没有预览面板（场景 json 里给画布配 viewPanel 指过去）'); return; }
    if (k.kind === 'url') {
      // 控制台 / 工作台：把网页摊到预览面板（在那儿看状态、跑工作流）
      pollNet();   // 顺手刷一下状态，双击后就该看到最新的点
      V.show({ url: p, title: n.name || k.name, kind: 'web', from: '流程画布' });
      say('预览面板里打开：' + (n.name || k.name));
      return;
    }
    V.show({ path: p, title: n.name || '', from: '流程画布' });
  }
  // 固定流程预设（kind:'preset'）：没有文件、没有地址，双击 = 把"这套做法"摊到预览面板。
  //   两种预览形式（节点上的 preview 字段，弹框里能选）：
  //     'text'   → **只读文字说明**（用 view 渲染器里最薄的那条"没有路径的 kind:'text'"支线）
  //     'canvas' → 一张**只读的静态小流程图**（renderers.view 里 kind:'preset' 那段，小方块 + 箭头）
  //   ⚠ 那张小图是预览、不是可编辑画布（要改就右键编辑这个节点的步骤）—— 用户明确要的是"看"。
  function openPreset(n, k, V) {
    const steps = flowPresetSteps(n.steps);
    const prompt = String(n.prompt || '').trim();
    const title = n.name || k.newName;
    if (String(n.preview || 'text') === 'canvas') {
      V.show({ kind: 'preset', steps: steps, prompt: prompt, title: title, from: '流程画布' });
    } else {
      const lines = [];
      steps.forEach((s, i) => lines.push((i + 1) + '. ' + s));
      if (prompt) { lines.push(''); lines.push('指令模板：'); lines.push(prompt); }
      if (!lines.length) lines.push('（这个预设还没写步骤 —— 右键「✎ 编辑节点」或在内置模板里挑一个）');
      V.show({
        kind: 'text', text: lines.join('\n'), title: title, from: '流程画布',
        note: '固定流程预设 · ' + steps.length + ' 步（只读：要改就右键编辑画布上这个节点）'
      });
    }
    say('预览面板里摊开：' + title + (steps.length ? '（' + steps.length + ' 步）' : ''));
  }
  // ---- 路径状态：异步查一遍（不阻塞画布），查完重画节点第三行 ----
  // 返回"这一轮真查了几个"：按钮点它好报一句实话（全都查过了就说没有要查的，别一直挂着"正在检查…"）
  async function checkPaths() {
    if (checking) { checkAgain = true; return -1; }
    const want = [];
    // 只查"文件类"的节点：控制台/工作台填的是网址（拿去 stat 一定报"找不到"），
    // 它们的状态走端口探测（netStat / pollNet）
    g.nodes.forEach(n => {
      const k = flowType(n.type);
      if (!n.path || k.kind === 'url' || pathStat[n.path] || want.indexOf(n.path) >= 0) return;
      want.push(n.path);
    });
    if (!want.length) return 0;
    checking = true;
    const F = window.app && window.app.file;
    if (!F || !F.stat) { want.forEach(p => { pathStat[p] = { exists: false, size: 0, noApi: true }; }); checking = false; render(); return want.length; }
    for (let i = 0; i < want.length; i++) {
      try {
        const r = await F.stat(want[i]);
        pathStat[want[i]] = { exists: !!r.exists, size: r.size || 0, isDir: !!r.isDir };
      } catch (e) { pathStat[want[i]] = { exists: false, size: 0 }; }
    }
    checking = false;
    if (!disposed) render();
    // 查的当儿又有人存了新路径（连着重填两个节点就会这样）⇒ 立刻补一轮。
    //   不补的话：后存的那个节点第三行永远是"…"、图片/视频也不出缩略图，用户只能去点 ⟳ 状态才看见
    //   —— 这正是本批"卡片要生动、状态要准"最容易被忽略的一环。
    if (checkAgain) {
      checkAgain = false;
      const more = await checkPaths();
      if (more > 0) return want.length + more;
    }
    return want.length;
  }
  // ★2026-09-26★ 待生成节点的**完成指示灯**（用户点名："每个节点带一个指示灯，完成好就是显示绿色、
  //   并改变内容为已有素材、然后自动定位文件"）：
  //   每 4 秒拿 `flowGenFull` 算出的目标路径去 stat 一次；文件一出现 ⇒ ① 切成「已有素材 · 参考」
  //   ② 把真实路径填进 path（双击就能预览/播放）③ 存盘 + 重画（灯自然变绿）④ 在画布上说一句。
  //   只在**真的出现**时才重画，平时完全不动界面（不会打扰拖动/连线）。
  async function checkGenDone() {
    const F = window.app && window.app.file;
    if (!F || !F.stat) return 0;
    let flipped = 0, names = [];
    for (const n of g.nodes) {
      if (String(n.mode || '').trim() !== FLOW_MODE_GEN) continue;
      const full = flowGenFull(n);
      if (!full) continue;
      let r = null;
      try { r = await F.stat(full); } catch (e) { r = null; }
      if (!r || !r.exists || r.isDir) continue;
      n.mode = FLOW_MODE_REF;      // 完成 ⇒ 素材性质自动改成「已有素材 · 参考」
      n.path = full;               // 完成 ⇒ 自动定位到这个真实文件
      flipped++;
      names.push(n.name || flowType(n.type).newName);
    }
    if (flipped) {
      save(); render(); checkPaths();
      say('✅ ' + names.join('、') + ' 已经生成 ⇒ 自动切成「' + FLOW_MODE_REF + '」并定位到文件（双击就能看/播）');
    }
    return flipped;
  }
  const genTimer = setInterval(() => { if (!disposed) checkGenDone(); }, 4000);
  // ★2026-09-26★ "正在跑"的闪烁指示（用户点名：豆包正在生成视频时，**豆包节点和那条视频节点都要闪**）。
  //   走**单独一个 running.json**（`{ids:["s1","t2"]}`），**绝不塞进 import.json** —— 那份一变就整页热重载，
  //   会把网页版窗口重挂、把正在跑的任务搞坏 ✗。这里只每 2 秒读一个小文件、给命中的节点加 `.run` 类，不动图、不重载。
  //   ★2026-09-27 改版（用户点名：「卡片左下角一个小灯 + 边框发亮就行，做得有科技感一点」）★
  //   旧那套是三处一起闪（第三行状态点闪 + 标题变黄 + 右上角一个「跑着」角标）⇒ 太吵、也不像"设备在跑"。
  //   现在只留两处**长在卡片自己身上**的表达：① 整圈边框青色呼吸发光；② 左下角一颗小灯（带一圈扩散光环 = 设备指示灯）。
  function ensureRunCss() {
    // 版本判据：点 ⟳ 只重新求值本文件、**不重建 DOM** ⇒ 旧那份 <style> 会留在 head 里；
    //   不比对版本的话，新样式永远加不进去（同 id 命中就 return 了）—— 这一步最容易漏，漏了就是"改了没变化"。
    //   ★2026-09-27 再改（用户反馈：「节点到哪里那里就闪烁，中间断了很多次」）★
    //   上一版给了三处**无限动画**（边框呼吸 + 小灯脉动 + 扩散光环）⇒ 在工作场景里看着就是"一直在闪"。
    //   现在**全部改成常亮**：灯亮着 = 在跑，靠颜色/外发光表达"科技感"，一点动画都不留（.run 类由 pollRunning 每 2 秒维持）。
    //   ★2026-09-27 三改（用户点名：「可以是呼吸闪烁」）★
    //   上一版全常亮 ⇒ 用户要"呼吸"：改成**一条 2.4 秒的平滑明暗脉动**（边框发光 + 小灯亮度/大小 + 光环扩散三处同一个节奏，
    //   ease-in-out 无限循环）。与最早那版"乱闪"的区别：**只有一个节奏、幅度收窄、绝不同步多个不同周期的动画**
    //   （那次 4 处不同周期一起动，看着就是"一直在闪、中间断了很多次"）。
    //   ⚠ `.run` 类仍由 pollRunning 每 2 秒无条件重贴 —— 重绘会重建节点 DOM、把类丢掉，这才是"灯灭掉"的真原因，跟动画无关。
    const VER = 'v4-lamp-breath';
    const old = document.getElementById('kun-flow-run-css');
    if (old && old.getAttribute('data-ver') === VER) return;
    if (old && old.parentNode) old.parentNode.removeChild(old);
    const st = document.createElement('style');
    st.id = 'kun-flow-run-css';
    st.setAttribute('data-ver', VER);
    st.textContent = [
      // 呼吸的关键帧：三处共用同一个 2.4s 节奏（只有明暗/大小在变，位置不动 ⇒ 不会"跳"）
      '@keyframes kunBreathGlow{'
        + '0%,100%{box-shadow:0 0 0 1px rgba(77,226,255,.55),0 0 10px rgba(77,226,255,.22),inset 0 0 12px rgba(77,226,255,.06),0 2px 10px rgba(0,0,0,.38);}'
        + '50%{box-shadow:0 0 0 1px rgba(77,226,255,.95),0 0 26px rgba(77,226,255,.55),inset 0 0 22px rgba(77,226,255,.16),0 2px 10px rgba(0,0,0,.38);}}',
      '@keyframes kunBreathLamp{0%,100%{opacity:.7;transform:scale(.9);}50%{opacity:1;transform:scale(1.08);}}',
      '@keyframes kunBreathRing{0%,100%{opacity:.22;transform:scale(.86);}50%{opacity:.62;transform:scale(1.14);}}',
      // 边框：青色呼吸发光（常亮的底色仍在 0% 帧里，所以"最暗的时候也是亮着的"，不会看着断掉）
      '.flow-node.run{border-color:#4de2ff !important;animation:kunBreathGlow 2.4s ease-in-out infinite;}',
      // 左下角小灯：径向渐变的灯芯（左上角高光）+ 双层外发光；半嵌在卡片角上（左/下各出框 4px），不占内容行的位置
      //   transform-origin 定在灯自己中心，缩放才像"呼吸"而不是"往右下长"
      '.flow-node.run::before{content:"";position:absolute;left:-4px;bottom:-4px;width:9px;height:9px;border-radius:50%;pointer-events:none;'
        + 'transform-origin:center;'
        + 'background:radial-gradient(circle at 35% 32%,#f2ffff 0 20%,#4de2ff 55%,#137fa6 100%);'
        + 'box-shadow:0 0 7px rgba(77,226,255,.95),0 0 16px rgba(77,226,255,.55);'
        + 'animation:kunBreathLamp 2.4s ease-in-out infinite;}',
      // 小灯外一圈细光环（设备指示灯的"灯罩"感）：跟着同一个节奏轻轻扩散/收拢
      '.flow-node.run::after{content:"";position:absolute;left:-7px;bottom:-7px;width:15px;height:15px;border-radius:50%;pointer-events:none;'
        + 'transform-origin:center;border:1px solid rgba(77,226,255,.45);'
        + 'animation:kunBreathRing 2.4s ease-in-out infinite;}',
      // 被选中的跑着节点：边框交回给"选中"那圈（--fc），只保留呼吸的青色外发光提示它还在跑
      '.flow-node.run.on{border-color:var(--fc) !important;'
        + 'animation:kunBreathGlowOn 2.4s ease-in-out infinite;}',
      '@keyframes kunBreathGlowOn{'
        + '0%,100%{box-shadow:0 0 0 1px var(--fc),0 6px 20px rgba(0,0,0,.5),0 0 10px rgba(77,226,255,.20);}'
        + '50%{box-shadow:0 0 0 1px var(--fc),0 6px 20px rgba(0,0,0,.5),0 0 20px rgba(77,226,255,.50);}}',
      // 系统里开了"减少动态效果"就退回常亮（无障碍 + 有人就是嫌动）
      '@media (prefers-reduced-motion: reduce){'
        + '.flow-node.run,.flow-node.run::before,.flow-node.run::after,.flow-node.run.on{animation:none !important;}}',
      // ---- 换步的"丝滑"收尾（★必须排在 .run 之后★：选择器权重相同，靠后者覆盖前者）----
      //   熄灭：`.run-out` 期间还在 `.run` 上，用一条 forwards 动画把三处一起淡掉（面板不上暗、只淡灯和光）
      '.flow-node.run-out{animation:kunGlowOut .4s ease-out forwards !important;}'
        + '.flow-node.run-out::before{animation:kunLampOut .4s ease-out forwards !important;}'
        + '.flow-node.run-out::after{animation:kunRingOut .4s ease-out forwards !important;}',
      '@keyframes kunGlowOut{to{box-shadow:0 0 0 1px rgba(77,226,255,0),0 0 0 rgba(77,226,255,0),inset 0 0 0 rgba(77,226,255,0),0 2px 10px rgba(0,0,0,.38);}}',
      '@keyframes kunLampOut{to{opacity:0;transform:scale(.55);}}',
      '@keyframes kunRingOut{to{opacity:0;transform:scale(1.5);}}',
    ].join('\n');
    (document.head || document.body).appendChild(st);
  }
  // ★多画布★ running.json 的路径**按当前 storeKey 现算**（以前是挂载时算死的 ⇒ 切了画布还会去读上一张的灯）。
  const runPathOf = (key) => (snapDir ? flowSnapFile(key, snapDir, 'running.json') : '');
  let runIds = [];
  async function pollRunning() {
    const F = window.app && window.app.file;
    const runPath = runPathOf(storeKey);
    if (!runPath || !F || !F.read) return;
    let ids = [];
    try {
      const r = await F.read(runPath);
      if (r && r.ok && r.text) { const o = JSON.parse(r.text); ids = (o && Array.isArray(o.ids)) ? o.ids.map(String) : []; }
    } catch (e) { ids = []; }
    // ⚠ 不能"ids 没变就 return"（2026-09-27 修）：画布重绘（导入 / 切面板 / 热重载）会把节点 DOM 重建一次，
    //   那一刻 `.run` 就没了，而 ids 没变 ⇒ 灯**再也不会亮回来**，用户看到的就是"断了很多次"。
    //   代价只是每 2 秒给十几个节点 toggle 一次 class，可忽略。
    runIds = ids;
    // 🔍 诊断心跳（临时）：轮询每次都会写这个小文件 —— 用来远程确认"这个画布实例的轮询到底跑没跑"。
    //   看到它一直在更新 = 轮询活着（那问题在贴类/样式）；一直不出现 = 轮询没跑（得换机制）。
    try { flowSnapWrite(storeKey, snapDir, 'beat.json', String(Date.now()) + ' ids=' + ids.join(',')); } catch (e) { wbWarn(e) }
    // 名单也塞进图里（g.running）：这样下一次重绘（导入/切场景/热重载）能直接把灯带上，
    // 不依赖"这个面板实例的轮询还活着"（用户 2026-09-27：灯必须跟着执行步骤走）。
    try { g.running = ids; } catch (e) { wbWarn(e) }
    ensureRunCss();
    // 样式到底进没进去 —— 决定要不要补一层静态内联发光（进去了就**纯 CSS 呼吸**，别用内联压住动画）
    const cssOk = !!document.getElementById('kun-flow-run-css');
    if (!ids.length) {
      // 全清：也走下面的渐隐，不要"啪一下全黑"
    }
    // ★2026-09-27 用户点名：「要实时对应，节点完成换节点要丝滑」★
    //   丝滑 = 旧节点**渐隐**、新节点**同时**接管，中间不许出现"两边都没灯"的空档。
    //   做法：熄灭不直接摘 `.run`，先挂 `.run-out`（CSS 里 400ms 渐隐，见 ensureRunCss），等它放完再摘；
    //   若这当中它又被点亮（下一轮 0.6s 内），立刻撤掉 `.run-out` 继续呼吸 ⇒ 连续换步看着是一口气交接。
    g.nodes.forEach((n) => {
      const el2 = document.querySelector('.flow-node[data-id="' + n.id + '"]');
      if (!el2) return;
      const on = ids.indexOf(String(n.id)) >= 0;
      const was = el2.classList.contains('run');
      if (on) {
        if (!was || el2.classList.contains('run-out')) { el2.classList.remove('run-out'); el2.classList.add('run'); }
        // ★简单 + 稳（用户 2026-09-27：「光效可以简单一点，保证稳定」）★
        //   只做一件事：给卡挂 `.run`，动画全在 CSS 里（呼吸）；**不再写内联样式** ——
        //   上一版内联 box-shadow 反而压住了动画，看着就是"只闪一下然后一直亮着"。
        //   唯一的兜底：万一样式没注入成功（cssOk=false），才补一层静态内联发光，保证"至少看得出哪步在跑"。
        if (!cssOk) {
          try {
            el2.style.borderColor = '#4de2ff';
            el2.style.boxShadow = '0 0 0 2px rgba(77,226,255,.85), 0 0 18px rgba(77,226,255,.45)';
          } catch (e) { wbWarn(e) }
        } else if (el2.style.boxShadow) { el2.style.borderColor = ''; el2.style.boxShadow = ''; }
      } else if (was && !el2.classList.contains('run-out')) {
        el2.classList.add('run-out');
        el2.__runT = setTimeout(() => {
          try { el2.classList.remove('run', 'run-out'); el2.style.borderColor = ''; el2.style.boxShadow = ''; } catch (e) { wbWarn(e) }
        }, 420);
      }
    });
  }
  // 0.6 秒一轮：用户要"实时对应"（原来是 2 秒 ⇒ 换步时肉眼能看出滞后）。
  //   代价 = 每秒不到两次小文件读，可忽略；DOM 只在**状态真变**时才动（上面那圈判断），所以不会把卡片刷花。
  const runTimer = setInterval(() => { if (!disposed) pollRunning(); }, 600);
  setTimeout(() => { if (!disposed) pollRunning(); }, 120);
  const fmtSize = (n) => (n < 1024 ? n + ' B' : (n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB'));

  // ---- 右键菜单 / 「＋ …节点 ▾」下拉（同一套渲染，节点菜单、空白菜单、三类添加菜单都走它）----
  let menuEl = null;
  function closeMenu() { if (menuEl && menuEl.parentNode) menuEl.parentNode.removeChild(menuEl); menuEl = null; }
  // 菜单项 = 图标（有官网图标就放图，否则单字）+ 名字 + 一句 tip（tip 直接取类型表的 `tip`，不另写一份）。
  // 结构：第一行「图标 名字」，tip 换行缩进在下面（flex-wrap + flex:0 0 100%）。
  function menuItem(it) {
    const b = el('button', 'flow-menu-item' + (it.danger ? ' danger' : '') + (it.off ? ' off' : ''), '');
    b.type = 'button';
    if (it.img || it.icon) {
      const ic = el('span', 'flow-menu-ic', '');
      flowIconInto(ic, { img: it.img, icon: it.icon }, 'flow-menu-img');
      b.appendChild(ic);
    }
    b.appendChild(el('span', 'flow-menu-text', it.label));
    if (it.tip) { b.appendChild(el('span', 'flow-menu-tip', it.tip)); b.title = it.tip; }
    if (it.off) b.disabled = true;
    else b.addEventListener('click', () => { closeMenu(); it.run(); });
    return b;
  }
  function showMenu(cx, cy, items) {
    closeMenu();
    const m = el('div', 'flow-menu');
    items.forEach(it => {
      if (it.sep) { m.appendChild(el('div', 'flow-menu-sep', '')); return; }
      // 分组小标题：不是按钮、点不动，只是给这一摞选项起个名（空白右键菜单按三类分组时用）。
      if (it.group) {
        const gi = el('div', 'flow-menu-group', it.group);
        gi.style.cssText = 'padding:5px 9px 2px;font-size:10px;font-weight:700;letter-spacing:.4px;'
          + 'color:var(--text-dim);opacity:.85;cursor:default;';
        if (it.title) gi.title = it.title;
        m.appendChild(gi);
        return;
      }
      m.appendChild(menuItem(it));
    });
    viewport.appendChild(m);
    // ★"能上下滑动 + 不能超出可视区"（用户 2026-09-21 点名的第二件事）★
    // ① 先定高度上限：46vh 与"面板本身多高"取小。8 项的工具菜单在矮面板里靠它**变成可滚动**，
    //    而不是把下面几项顶到 .flow-viewport 外面 —— 那一层是 overflow:hidden，溢出的项**既看不见也点不着**。
    // ② 再摆位：默认贴着触发点往下；**下方放不下就向上弹**（工具栏在面板最下面一行时也能完整操作）；
    //    上下都不够（面板很矮）就夹在视口里，并把高度收到真正可用的大小，剩下的交给滚动条。
    // 内联写 max-height/overflow-y（而不是只靠 styles.css）：这样"能不能滚""会不会出界"跟样式表加载无关，
    //   离屏自检读内联样式也能验证（styles.css 末尾另有一份同口径的规则，负责滚动条外观）。
    const r = viewport.getBoundingClientRect();
    const capH = Math.max(90, Math.min(Math.round((window.innerHeight || 800) * 0.46), Math.round(r.height - 8)));
    m.style.maxHeight = capH + 'px';
    m.style.overflowY = 'auto';
    m.style.overscrollBehavior = 'contain';   // 滚到菜单尽头别把画布/整页跟着滚
    let left = Math.max(4, Math.min(cx - r.left, r.width - m.offsetWidth - 6));
    let top = cy - r.top;
    const mh = m.offsetHeight;
    if (top + mh + 6 > r.height && top - mh - 2 >= 4) top = top - mh - 2;   // ← 向上弹
    if (top + mh + 6 > r.height) {                                          // 上下都不够：夹住 + 再收高度
      top = 4;
      m.style.maxHeight = Math.max(90, Math.round(r.height - 10)) + 'px';
    }
    top = Math.max(4, Math.min(top, Math.max(4, r.height - m.offsetHeight - 6)));
    m.style.left = Math.round(left) + 'px';
    m.style.top = Math.round(top) + 'px';
    menuEl = m;
  }
  function nodeMenu(n) {
    const t = flowType(n.type);
    const items = [{ label: '✎ 编辑节点…', run: () => openDialog(n) }];
    if (t.kind === 'webai') {
      // 网页版 AI 节点没有预览、也没有软件路径：右键只给"打开那个窗口"和"去顶栏那边找"
      items.push({ label: '🌐 打开网页版窗口', run: () => nodeTypeOpen(n) });
      items.push({ label: '⤴ 顶栏也有同一个图标', off: true, run: () => {} });
    } else if (t.kind === 'preset') {
      // 固定流程预设：也没有文件/地址 —— 右键只给"摊开这套做法"（双击同效）
      items.push({ label: '📋 摊开这套做法（预览）', run: () => nodeTypeOpen(n) });
      items.push({ label: '🧩 换一个内置模板…', run: () => openDialog(n) });
    } else if (t.kind === 'url') {
      items.push({ label: '🌐 在预览里打开', off: !n.path, run: () => nodeTypeOpen(n) });
      items.push({ label: '🔄 重新看状态', run: () => { pollNet(); say('正在看端口…'); } });
    } else if (t.kind === 'app') {
      items.push({ label: '🖥 打开软件', off: !n.path, run: () => nodeTypeOpen(n) });
      items.push({ label: '📂 定位到文件夹', off: !n.path, run: () => revealPath(n.path) });
    } else {
      items.push({ label: '📄 在预览里打开', off: !n.path, run: () => nodeTypeOpen(n) });
      items.push({ label: '📂 定位到文件夹', off: !n.path, run: () => revealPath(n.path) });
    }
    items.push({ sep: true });
    items.push({ label: '🗑 删除节点', danger: true, run: () => { sel = { type: 'node', id: n.id }; render(); removeSel(); } });
    return items;
  }
  // 一条线的右键菜单（用户要的"右键连线可以改类型或删除"）：
  //   三型各一项（当前那一型前面打 ✓），点一下就改 + 立刻存盘重画；下面是删除。
  //   为什么把当前型也列出来（而不是只列另两型）：一眼能看出"这条线现在算哪一型"，
  //   尤其是老图（没有 kind 字段）—— 那个型是推断出来的，菜单里直接写明白。
  function edgeMenu(e, kind, a, b) {
    const nm = (x) => (x && (x.name || flowType(x.type).name)) || '？';
    const items = [{
      group: '这条线：' + nm(a) + ' → ' + nm(b),
      title: '现在按「' + flowWireName(kind) + '」画' + (e.kind ? '' : '（老图没记线型，这是按两端节点推断的；点一下就会记下来）')
    }];
    FLOW_WIRES.forEach(w => {
      const cur = w.id === kind;
      items.push({
        label: (cur ? '✓ ' : '　') + w.name + '线',
        icon: w.id === 'seq' ? '━' : (w.id === 'how' ? '─' : '┄'),
        off: false,
        tip: w.hint + (cur ? '\n（现在就是这一型）' : '\n点一下 = 把这条线改成' + w.name + '线'),
        run: () => {
          e.kind = w.id;
          save(); render();
          say('这条线现在是「' + w.name + '」线');
        }
      });
    });
    items.push({ sep: true });
    items.push({
      label: '🗑 删除这条线', danger: true, icon: '✕',
      tip: nm(a) + ' → ' + nm(b),
      run: () => { g.edges = g.edges.filter(x => x !== e); if (sel && sel.type === 'edge' && sel.id === e.id) sel = null; save(); render(); say('删掉一条线'); }
    });
    return items;
  }
  // 刚连完一条线冒出来的小气泡（用户："判完弹一个小气泡让我一键改成另两种"）。
  //   三个键 = 三种线型（当前那一型高亮）；就地出现在松手的位置旁边（眼睛和手都还在那儿）。
  //   关掉的时机：点了某一型 / 点画布别处 / Esc / 8 秒没人理（免得一直挂在图上）。
  function closeBubble() {
    if (bubbleTimer) { clearTimeout(bubbleTimer); bubbleTimer = null; }
    if (bubbleEl && bubbleEl.parentNode) bubbleEl.parentNode.removeChild(bubbleEl);
    bubbleEl = null;
  }
  function showKindBubble(cx, cy, e, b) {
    closeBubble();
    const box = el('div', 'flow-kind-bubble', '');
    box.style.cssText = 'position:absolute;z-index:7;display:flex;align-items:center;gap:4px;padding:4px 6px;'
      + 'border:1px solid var(--border);border-radius:8px;background:var(--bg-panel,#141a26);'
      + 'box-shadow:0 6px 18px rgba(0,0,0,.4);font-size:10.5px;color:var(--text-dim);white-space:nowrap;';
    const lb = el('span', '', '线型');
    lb.style.cssText = 'padding:0 2px;';
    box.appendChild(lb);
    FLOW_WIRES.forEach(w => {
      const cur = w.id === flowWireKind(e, nodeById(e.from), b);
      const bt = mkBtn(w.name, w.hint);
      bt.dataset.kind = w.id;                    // 探针/自检认得出的抓手
      bt.style.cssText = 'padding:2px 7px;font-size:10.5px;'
        + (cur ? 'border-color:' + flowWireStyle(w.id).color + ';color:' + flowWireStyle(w.id).color + ';font-weight:700;' : '');
      bt.addEventListener('click', () => {
        e.kind = w.id;
        save(); render(); closeBubble();
        say('这条线改成「' + w.name + '」线（右键任意一条线都能再改）');
      });
      box.appendChild(bt);
    });
    const x = el('button', 'file-refresh', '✕');
    x.type = 'button'; x.title = '就这样（不再改）';
    x.style.cssText = 'padding:2px 6px;font-size:10.5px;';
    x.addEventListener('click', closeBubble);
    box.appendChild(x);
    viewport.appendChild(box);
    // 摆位：默认贴在松手处右下，出界就翻到另一侧（跟菜单一个口径，别顶出可视区）
    const r = viewport.getBoundingClientRect();
    const bw = box.offsetWidth || 190, bh = box.offsetHeight || 24;
    let left = cx - r.left + 8, top = cy - r.top + 10;
    if (left + bw + 6 > r.width) left = Math.max(4, cx - r.left - bw - 8);
    if (top + bh + 6 > r.height) top = Math.max(4, cy - r.top - bh - 8);
    box.style.left = Math.round(Math.max(4, left)) + 'px';
    box.style.top = Math.round(Math.max(4, top)) + 'px';
    bubbleEl = box;
    bubbleTimer = setTimeout(() => { bubbleTimer = null; closeBubble(); }, 8000);
  }
  // 新节点落在哪儿：**不传坐标就用当前可视区的中间**（用户点的："点一下就按该类型在当前画布可视区域中间建节点"）。
  // 为什么要现算而不是在"打开菜单"那一刻算：菜单可能开着一会儿（用户还在挑），
  //   期间画布被平移/缩放了的话，按老坐标落点就跑到可视区外面去了。
  function addSpot(wx, wy) {
    if (wx != null && wy != null) return { x: wx, y: wy };
    const vp = viewport.getBoundingClientRect();
    return toWorld(vp.left + vp.width / 2 - 95, vp.top + vp.height / 2 - 30);   // 减半张卡片 ≈ 落在正中
  }
  // 某一类的类型清单（三个「＋ …节点 ▾」各用各的；空白右键菜单把三类拼在一起）。
  // 每项 = 图标（官网图标优先）+ 名字 + 一句 tip（tip 就是类型表里的 `tip`，不在菜单里另写一份说明）。
  function typeItems(c, wx, wy) {
    const mk = (t) => ({
      label: t.name + (t.kind === 'webai' ? '（免费网页版）' : ''),
      icon: t.icon, img: t.img, tip: t.tip,
      run: () => { const p = addSpot(wx, wy); addNode(t.id, p.x, p.y); }
    });
    const list = flowTypesOfCat(c.id);
    // 防御：万一某一类一个类型都没有（现在不可能），也别给一个空菜单 —— 按兜底类型（FLOW_TYPES[0]）建
    return list.length ? list.map(mk) : [mk(FLOW_TYPES[0])];
  }
  // 点「＋ X节点 ▾」= 在按钮正下方弹出**只有这一类**的清单（三个菜单互斥：showMenu 会先 closeMenu）
  function openAddMenu(c, btn) {
    const r = btn.getBoundingClientRect();
    if (!flowTypesOfCat(c.id).length) {
      const p = addSpot();
      addNode(FLOW_TYPES[0].id, p.x, p.y);
      say('「' + c.name + '」这一类暂时是空的 —— 按兜底类型「' + FLOW_TYPES[0].name + '」建了一个');
      return;
    }
    showMenu(r.left + 6, r.bottom + 2, typeItems(c));
  }
  // 空白右键的菜单：三类各起一个小标题（跟工具栏三个入口同一份数据、同一个分组顺序）
  function typeMenu(wx, wy) {
    const out = [];
    FLOW_CATS.forEach(c => {
      const list = flowTypesOfCat(c.id);
      if (!list.length) return;
      out.push({ group: c.name + '（' + list.length + '）', title: c.name + '：' + c.hint });
      typeItems(c, wx, wy).forEach(it => out.push(it));
    });
    return out;
  }
  function blankMenu(wx, wy) {
    return typeMenu(wx, wy).concat([
      { sep: true },
      { label: '⤢ 适应窗口', run: fit },
      { label: '⧉ 复制成 Markdown', run: () => exportText('md') }
    ]);
  }

  // ---- 编辑节点弹框（所有类型都有 名称 / 描述；"有真实目标"的再多一个 路径/地址/程序 栏；
  //      其余栏全由类型表声明：texts 多行 / pick 现算下拉 / selects 固定下拉 / nums 数字 / tpl 内置模板）----
  let dlgEl = null;
  function closeDialog() { if (dlgEl && dlgEl.parentNode) dlgEl.parentNode.removeChild(dlgEl); dlgEl = null; }
  function openDialog(n, isNew) {
    closeDialog();
    const t = flowType(n.type);
    const box = el('div', 'flow-dlg');
    const card = el('div', 'flow-dlg-box');
    card.appendChild(el('div', 'flow-dlg-title', '编辑节点 · ' + t.name + (isNew ? '（新）' : '')));
    const mkRow = (label, hint) => {
      const row = el('div', 'flow-dlg-row');
      row.appendChild(el('label', 'flow-dlg-label', label));
      const inp = el('input', 'flow-dlg-input');
      inp.type = 'text'; inp.placeholder = hint || ''; inp.spellcheck = false;
      row.appendChild(inp);
      return { row: row, inp: inp };
    };
    // 前两个字段（名称 / 描述）**所有类型都一样**；第三个字段只有"有真实目标"的类型才有：
    //   文件类=「路径」（写到文件名）／网页类=「地址」（http://…）／软件类=「程序」（.exe 或 .lnk）
    //   ⚠ 两类节点**没有第三个字段**（用户点名"没有真实文件路径"）：
    //     · 网页版 AI（webai）—— 双击就是开顶栏那个窗口，填路径毫无意义（填了还会长出个假状态点）；
    //     · 固定流程预设（preset）—— 它的"内容"是步骤清单 + 指令模板，本来就不对应磁盘上的任何东西。
    // 之后还可能多出几栏，全部由类型表声明（以后加类型只改 FLOW_TYPES）：
    //   t.texts   = [{ key, label, rows, hint }]         多行文本（video 的 plot / html 的要做什么 / 工具类的 duty）
    //   t.pick    = { key, label, from }                 下拉，选项现算（⚠ 2026-09-26 起没有类型用它了：
    //                                                    video 的「用什么方式生成」已改成认连线，机制留作通用能力）
    //   t.selects = [{ key, label, options, ui }]        固定选项下拉（段落 / 用途 / 预览形式）
    //   t.nums    = [{ key, label, hint }]               数字栏（起止秒，允许只填一个）
    //   t.tpl     = { label, list:[{name,steps,prompt}] } 内置模板下拉（选中就填进 steps/prompt，之后照样能手改）
    const isUrl = t.kind === 'url', isApp = t.kind === 'app';
    const isWebAi = t.kind === 'webai', isPreset = t.kind === 'preset';
    const texts = t.texts || [], pick = t.pick || null;
    const selects = t.selects || [], nums = t.nums || [];
    // ★「素材性质」（mode）是内容节点的第一定性栏：从 selects 里拆出来、渲染在路径栏后面第一个
    //   （先定"这个素材是参考还是待生成"，再往下填别的；老图没有 mode ⇒ 下拉值为空、保存照常）。
    const modeSel = selects.filter(f => f.key === 'mode')[0] || null;
    const restSelects = selects.filter(f => f.key !== 'mode');
    // 取消时判断"改没改"：新字段一起记下来（**老图里这些字段是 undefined ⇒ 当空串**，不会因为缺字段报错）
    const before = { name: n.name || '', desc: n.desc || '', path: n.path || '' };
    texts.forEach(f => { before[f.key] = n[f.key] || ''; });
    if (pick) before[pick.key] = n[pick.key] || '';
    selects.forEach(f => { before[f.key] = n[f.key] == null ? '' : String(n[f.key]); });
    nums.forEach(f => { before[f.key] = n[f.key] == null ? '' : String(n[f.key]); });
    (t.dirs || []).forEach(f => { before[f.key] = n[f.key] || ''; });
    const r1 = mkRow('名称', t.newName);
    // ★描述（2026-09-26 用户点名）：内容节点用**大文本框**（`t.descRows`，写"要求"那一栏）；
    //   video 连这栏都不要（`t.noDesc`）⇒ r2 = null，下面每处用到 r2 的地方都先判空。
    //   ⚠ 这里**不能调 mkCol**（它定义在后面、const 有 TDZ）⇒ 就地拼一个竖排行（样式与 mkCol 一致）。
    const descRows = Number(t.descRows || 0);
    let r2 = null;
    if (descRows > 1) {
      const dRow = el('div', 'flow-dlg-row');
      dRow.style.cssText = 'flex-direction:column;align-items:stretch;gap:3px;';
      const dLb = el('label', 'flow-dlg-label', t.descLabel || '描述');
      dLb.style.cssText = 'width:auto;';
      dRow.appendChild(dLb);
      const dTa = el('textarea', 'flow-dlg-input flow-dlg-desc');
      dTa.rows = descRows;
      dTa.placeholder = t.descHint || '';
      dTa.spellcheck = false;
      dTa.style.cssText = 'flex:0 0 auto;width:100%;height:' + (18 * descRows + 14) + 'px;resize:vertical;line-height:1.5;'
        + 'font-family:var(--sans);font-size:11.5px;';
      dRow.appendChild(dTa);
      r2 = { row: dRow, inp: dTa };
    } else if (!t.noDesc) {
      r2 = mkRow('描述', '一句话说明这一步做什么（显示在节点第二行）');
    }
    const r3 = (isWebAi || isPreset) ? null : mkRow(t.pathLabel || '路径', t.pathHint || '');
    r1.inp.value = before.name;
    if (r2) r2.inp.value = before.desc;
    if (r3) r3.inp.value = before.path;
    // ★路径栏带选择按钮（2026-09-23 第十轮 + 第十一轮修正；2026-09-29 修 folder 节点）：
    //   内容节点（参考素材）= **选具体文件**（app.pickFile）；
    //   ★folder 节点（FLOW_TYPES.folder 带 kind:'dir'，路径写的是"文件夹本身"）= **选文件夹**（app.pickFolder）★
    //   —— 2026-09-29 用户报：「修复项目文件夹节点，应该是选择文件夹不是选具体文件」（原来一律挂 app.pickFile，选不到文件夹）。
    //   选中后回填到路径栏；老宿主没有对应 IPC ⇒ 按钮不显示（不崩）。
    if (r3) {
      const isDirPath = String(t.kind || '') === 'dir';
      const pkBtn = el('button', 'file-refresh flow-dlg-pick', isDirPath ? '📁 选文件夹' : '📁 选文件');
      pkBtn.type = 'button';
      pkBtn.title = isDirPath
        ? '弹出系统文件夹选择器，选中文件夹后回填（写到文件夹本身，不带文件名）'
        : '弹出系统文件选择器，选中素材文件后回填到路径栏（真实路径，不用手打）';
      pkBtn.style.cssText = 'flex:0 0 auto;margin-left:6px;font-size:11px;padding:1px 6px;';
      pkBtn.addEventListener('click', async () => {
        try {
          if (isDirPath) {
            if (!(window.app && window.app.pickFolder)) return;
            const dir = await window.app.pickFolder();
            if (dir) { r3.inp.value = dir; r3.inp.focus(); }
          } else {
            if (!(window.app && window.app.pickFile)) return;
            const p = await window.app.pickFile();
            if (p) { r3.inp.value = p; r3.inp.focus(); }
          }
        } catch (e) { wbWarn(e) }
      });
      const hasPicker = isDirPath ? !!(window.app && window.app.pickFolder) : !!(window.app && window.app.pickFile);
      if (hasPicker) r3.row.appendChild(pkBtn);
    }
    // 多出来的那几栏走**竖排**（标签在上、控件在下）：会出现「情节 / 提示词」「要做什么」
    // 这种长标签，老的横排（标签固定 34px）会把输入框挤没。样式 inline，理由同 catStat（只许动本文件）。
    const mkCol = (label) => {
      const row = el('div', 'flow-dlg-row');
      row.style.cssText = 'flex-direction:column;align-items:stretch;gap:3px;';
      const lb = el('label', 'flow-dlg-label', label);
      lb.style.cssText = 'width:auto;';
      row.appendChild(lb);
      return row;
    };
    const xrows = [];   // [{ key, el, row }]：保存时按 key 写进节点对象
    // 内置模板下拉（只有声明了 tpl 的类型有，现在 = 固定流程预设）：
    // 先建好、等下面两栏建完再挂 change（change 里按 key 找到那两个 textarea 填进去）。
    // ⚠ 它自己**不是一个节点字段**（"填表助手"，不是内容）⇒ 不进 xrows、不会被存进 localStorage。
    let tplRow = null, tplSel = null;
    if (t.tpl && (t.tpl.list || []).length) {
      tplRow = mkCol(t.tpl.label || '内置模板');
      tplSel = el('select', 'flow-dlg-input flow-dlg-tpl');
      tplSel.style.cssText = 'flex:0 0 auto;width:100%;font-family:var(--sans);font-size:11.5px;';
      const op0 = el('option', '', '（不用模板，自己写）');
      op0.value = '';
      tplSel.appendChild(op0);
      t.tpl.list.forEach((tp, i) => {
        const op = el('option', '', tp.name);
        op.value = String(i);
        tplSel.appendChild(op);
      });
      tplRow.appendChild(tplSel);
      if (t.tpl.hint) tplRow.appendChild(el('div', 'flow-dlg-note', t.tpl.hint));
    }
    texts.forEach(f => {
      const row = mkCol(f.label);
      const ta = el('textarea', 'flow-dlg-input');
      ta.rows = f.rows || 3;
      ta.placeholder = f.hint || '';
      ta.spellcheck = false;
      ta.style.cssText = 'flex:0 0 auto;width:100%;height:' + (18 * (f.rows || 3) + 14) + 'px;resize:vertical;line-height:1.5;'
        + 'font-family:var(--sans);font-size:11.5px;';
      ta.value = before[f.key];
      row.appendChild(ta);
      xrows.push({ key: f.key, el: ta, row: row });
    });
    if (pick) {
      const row = mkCol(pick.label);
      // ⚠ flex:0 0 auto 必须写：`.flow-dlg-input` 自带 `flex:1`（= 主轴撑满），
      //   在竖排的行里主轴是**高度** ⇒ 不覆盖的话这栏会被压成 0 高（styles.css 不许改，只能在这儿压回去）。
      const sel = el('select', 'flow-dlg-input');
      sel.style.cssText = 'flex:0 0 auto;width:100%;font-family:var(--sans);font-size:11.5px;';
      // 选项**现算**（所有工具节点的名字 + 「未定」），不写死列表：以后加工具节点，这里自己多一项
      flowMethodOptions().forEach(v => {
        const op = el('option', '', v);
        op.value = v;
        sel.appendChild(op);
      });
      sel.value = before[pick.key] || '未定';
      row.appendChild(sel);
      xrows.push({ key: pick.key, el: sel, row: row });
    }
    // 固定选项下拉（段落 / 用途 / 预览形式）：选项可以写 '字符串'，也可以写 { v, t }（值 + 给人看的字）
    // ⚠「素材性质」（mode）不在这里渲染 —— 它被 modeSel 拆出去、排在路径栏后面第一个（见下）。
    restSelects.forEach(f => {
      const row = mkCol(f.label);
      const sel = el('select', 'flow-dlg-input flow-dlg-sel');
      sel.style.cssText = 'flex:0 0 auto;width:100%;font-family:var(--sans);font-size:11.5px;';
      sel.dataset.key = f.key;
      (f.options || []).forEach(o => {
        const isObj = o && typeof o === 'object';
        const v = isObj ? String(o.v) : String(o);
        const op = el('option', '', isObj ? String(o.t) : (v || '（没定）'));
        op.value = v;
        sel.appendChild(op);
      });
      sel.value = before[f.key];
      row.appendChild(sel);
      xrows.push({ key: f.key, el: sel, row: row });
    });
    // 数字栏（起止秒）：允许只填一个 ⇒ 两栏各自独立，没有必填、也不做"起必须小于止"的校验
    //   （用户原话"两个数字，允许只填一个"；硬校验只会让人填不进去）
    nums.forEach(f => {
      const row = el('div', 'flow-dlg-row');
      row.appendChild(el('label', 'flow-dlg-label', f.label));
      const inp = el('input', 'flow-dlg-input flow-dlg-num');
      inp.type = 'number'; inp.min = '0'; inp.step = '0.1';
      inp.placeholder = f.hint || '';
      inp.style.cssText = 'flex:0 0 auto;width:110px;font-family:var(--sans);font-size:11.5px;';
      inp.value = before[f.key];
      inp.dataset.key = f.key;
      row.appendChild(inp);
      xrows.push({ key: f.key, el: inp, row: row });
    });
    // 「生成的文件名 + 存到文件夹」栏（dirs，2026-09-23 第七轮 + 修正 + 第十一轮）：只有"素材性质=待生成"才有意义 ⇒ 弹框里只在待生成时显示。
    //   第十一轮用户原话"待生成也要有个选择文件夹"⇒ dir 栏带「📁 选文件夹」按钮（app.pickFolder 真实选文件夹）。
    const dirRows = [];
    (t.dirs || []).forEach(f => {
      const row = mkCol(f.label);
      const inp = el('input', 'flow-dlg-input');
      inp.type = 'text'; inp.placeholder = f.hint || ''; inp.spellcheck = false;
      inp.style.cssText = 'width:100%;font-family:var(--sans);font-size:11.5px;';
      inp.value = before[f.key];
      inp.dataset.key = f.key;
      if (f.key === 'dir') {
        // 存到文件夹：input + 📁 选文件夹 按钮同一行（竖排行里再包一层横排容器）
        const line = el('div', '');
        line.style.cssText = 'display:flex;gap:4px;width:100%;align-items:center;';
        inp.style.cssText = 'flex:1 1 auto;min-width:0;font-family:var(--sans);font-size:11.5px;';
        line.appendChild(inp);
        const pkBtn = el('button', 'file-refresh flow-dlg-pick', '📁 选文件夹');
        pkBtn.type = 'button';
        pkBtn.title = '弹出系统文件夹选择器，选中生成文件存放的文件夹后回填（真实路径，不用手打）';
        pkBtn.style.cssText = 'flex:0 0 auto;font-size:11px;padding:1px 6px;';
        pkBtn.addEventListener('click', async () => {
          try {
            if (!(window.app && window.app.pickFolder)) return;
            const dir = await window.app.pickFolder();
            if (dir) { inp.value = dir; inp.focus(); }
          } catch (e) { wbWarn(e) }
        });
        if (window.app && window.app.pickFolder) line.appendChild(pkBtn);
        row.appendChild(line);
      } else {
        row.appendChild(inp);
      }
      xrows.push({ key: f.key, el: inp, row: row });
      dirRows.push({ key: f.key, row: row });
    });
    // 素材性质=待生成 才显示生成文件名栏（别的模式藏起来，别让"生成文件名"出现在参考素材的框里）；
    // 反过来：**路径栏只有参考素材才有**（2026-09-23 第十轮，用户原话"选择已有素材参考才会有路径，
    // 选择待生成就不显示路径"）—— 待生成的东西还没有现成素材路径，路径栏整行藏掉（按钮跟着藏）。
    const applyDirVis = () => {
      const mx = xrows.filter(x => x.key === 'mode')[0];
      const mv = String(mx && mx.el ? mx.el.value : (before.mode || '')).trim();
      const isGen = (mv === FLOW_MODE_GEN);
      dirRows.forEach(r => { r.row.style.display = isGen ? '' : 'none'; });
      if (r3) r3.row.style.display = isGen ? 'none' : '';   // 待生成 ⇒ 路径栏藏（参考素材 ⇒ 显示）
    };
    // 模板下拉的 change：把选中模板的 steps / prompt 填进对应的多行栏（找不到那一栏就什么都不做）
    if (tplSel) {
      tplSel.addEventListener('change', () => {
        const i = Number(tplSel.value);
        const tp = (t.tpl.list || [])[i];
        if (!tp || tplSel.value === '') return;
        ['steps', 'prompt'].forEach(key => {
          const x = xrows.filter(y => y.key === key)[0];
          if (x && tp[key] != null) x.el.value = tp[key];
        });
        setStat('✓ 已把「' + tp.name + '」填进下面两栏 —— 还能接着手改（改完点保存）', 'ok');
      });
    }
    const pstat = el('div', 'flow-dlg-stat', '');
    const note = el('div', 'flow-dlg-note', t.note || '');
    const btns = el('div', 'flow-dlg-btns');
    const mk = (label, cls) => { const b = el('button', 'file-refresh' + (cls ? ' ' + cls : ''), label); b.type = 'button'; return b; };
    // 「📄 新建空文件」只对文件类有意义：工具节点填的是地址/程序，不是要新建的文件
    const newBtn = t.kind === 'file' ? mk('📄 新建空文件') : null;
    const cancel = mk('取消');
    const ok = mk('保存', 'primary');
    (newBtn ? [newBtn, cancel, ok] : [cancel, ok]).forEach(b => btns.appendChild(b));
    // ★素材性质下拉（mode）：单独建、放在路径栏后面第一个（"这个素材是参考还是待生成"先定下来）
    const modeRow = modeSel ? (() => {
      const row = mkCol(modeSel.label);
      const sel = el('select', 'flow-dlg-input flow-dlg-sel');
      sel.style.cssText = 'flex:0 0 auto;width:100%;font-family:var(--sans);font-size:11.5px;';
      sel.dataset.key = modeSel.key;
      (modeSel.options || []).forEach(o => {
        const isObj = o && typeof o === 'object';
        const v = isObj ? String(o.v) : String(o);
        const op = el('option', '', isObj ? String(o.t) : (v || '（没定）'));
        op.value = v;
        sel.appendChild(op);
      });
      sel.value = before[modeSel.key] == null ? '' : String(before[modeSel.key]);
      row.appendChild(sel);
      xrows.push({ key: modeSel.key, el: sel, row: row });
      sel.addEventListener('change', () => { applyDirVis(); refreshStat(); });   // 切待生成：露「生成的文件名」栏 + 状态行跟着换说法
      return row;
    })() : null;
    card.appendChild(r1.row); if (r2) card.appendChild(r2.row);
    if (r3) card.appendChild(r3.row);
    if (modeRow) card.appendChild(modeRow);
    applyDirVis();   // 开框时按老值定一次显隐（老图没有 mode ⇒ 栏藏起来，卡片零变化）
    if (tplRow) card.appendChild(tplRow);        // 模板下拉排在它要填的那两栏**前面**（读起来才顺）
    xrows.forEach(x => { if (x.row !== modeRow) card.appendChild(x.row); });
    card.appendChild(pstat); card.appendChild(note); card.appendChild(btns);
    box.appendChild(card);
    viewport.appendChild(box);
    dlgEl = box;   // ⚠ 必须记下来：不记的话 closeDialog() 永远找不到它 ⇒ 每开一次就多留一个弹框（探针逮到的）

    let statTimer = null;
    const setStat = (text, cls) => { pstat.textContent = text; pstat.className = 'flow-dlg-stat' + (cls ? ' ' + cls : ''); };
    async function refreshStat() {
      // 没有"目标"栏可查的两类节点：直接说清双击干什么（别显示"还没填路径"这种误导话）
      if (!r3) {
        setStat(isPreset
          ? '· 这个节点不用填文件/地址 —— 它的内容就是「步骤清单 + 指令模板」；双击它把这份做法摊到预览面板（只读，要改就回这儿改）'
          : '· 这个节点不用填文件/地址 —— 双击它就打开顶栏那个同款的免费网页版窗口（同一个登录态，不花 API token）', '');
        return;
      }
      const p = r3.inp.value.trim();
      if (newBtn) newBtn.style.display = 'none';
      if (!p) {
        // 待生成模式：路径栏藏起来了，状态行别再拿"还没填路径"吓人 —— 改提示填生成的文件名/文件夹
        const mx2 = xrows.filter(x => x.key === 'mode')[0];
        const mv2 = String(mx2 && mx2.el ? mx2.el.value : '').trim();
        if (mx2 && mv2 === FLOW_MODE_GEN) {
          setStat('（待生成 —— 填「生成的文件名」和「存到文件夹」就行，不用素材路径）', '');
          return;
        }
        setStat(isUrl ? '（还没填地址 —— 一般不用改，默认就是本机这个端口）'
          : isApp ? '（还没填程序 —— 把桌面快捷方式（.lnk）的路径粘进来最稳）'
            : '（还没填路径 —— 只填名称和描述也行，以后再补）', '');
        return;
      }
      if (isUrl) {
        // 网页类：只校验格式 + 顺手看端口通不通（状态点的同一个探测）
        if (!flowUrlOk(p)) { setStat('⚠ 地址要写完整：http://127.0.0.1:8188/', 'bad'); return; }
        const pp = flowUrlPort(p);
        if (!pp) { setStat('· 地址看着没问题（看不出端口，就没法看状态）', ''); return; }
        const N = window.app && window.app.net;
        if (!N || !N.probe) { setStat('（宿主还没重启过：重启一次 GUI 才能看端口状态）', 'warn'); return; }
        setStat('… 正在看端口 ' + pp.port, '');
        const r = await N.probe(pp.host, pp.port, 1200);
        if (disposed) return;
        netStat[pp.host + ':' + pp.port] = { open: !!(r && r.open), at: Date.now() };
        if (r && r.open) setStat('✓ 在跑（端口 ' + pp.port + ' 通）', 'ok');
        else setStat('● 没运作（端口 ' + pp.port + ' 不通 —— 双击这个节点打开看看起没起）', 'bad');
        render();
        return;
      }
      if (!flowPathOk(p)) { setStat('⚠ ' + (isApp ? '程序路径' : '路径') + '要写完整：盘符 + 目录 + ' + (isApp ? '程序名' : '文件名'), 'bad'); return; }
      const F = window.app && window.app.file;
      if (!F || !F.stat) { setStat('（宿主还没重启过：重启一次 GUI 才能读写文件）', 'warn'); return; }
      const r = await F.stat(p);
      pathStat[p] = { exists: !!r.exists, size: r.size || 0, isDir: !!r.isDir };
      if (r.exists && r.isDir) setStat('⚠ 这是个文件夹 —— 要写到' + (isApp ? '程序名' : '文件名'), 'bad');
      else if (r.exists) setStat((isApp ? '✓ 程序在，' : '✓ 文件在，') + fmtSize(r.size || 0), 'ok');
      else if (isApp) setStat('⚠ 找不到这个程序 —— 路径要指到 .exe 或桌面快捷方式（.lnk）', 'bad');
      else {
        setStat('· 文件还不存在 —— 保存后会连路径一起记住，第一次存盘时自动建；也可以现在点「新建空文件」', 'warn');
        if (newBtn) newBtn.style.display = '';
      }
      if (!disposed) render();
    }
    // 目标栏的输入监听：⚠ 网页版 AI 节点**没有这一栏**（r3 是 null），不判这一下会在开框时直接抛异常 ——
    // 抛了就轮不到下面的 refreshStat() 和按钮绑定，表现是"弹框里状态行空的、点取消也关不掉"（探针逮到的）。
    if (r3) r3.inp.addEventListener('input', () => { if (statTimer) clearTimeout(statTimer); statTimer = setTimeout(refreshStat, 350); });
    function commit() {
      const pth = r3 ? r3.inp.value.trim() : '';
      if (pth && isUrl && !flowUrlOk(pth)) { say('地址要写完整：http://…'); r3.inp.focus(); return; }
      if (pth && !isUrl && !flowPathOk(pth)) { say((isApp ? '程序路径' : '路径') + '要写完整（盘符 + 目录 + ' + (isApp ? '程序名' : '文件名') + '）'); r3.inp.focus(); return; }
      n.name = r1.inp.value.trim() || t.newName;
      if (r2) n.desc = String(r2.inp.value == null ? '' : r2.inp.value).trim();   // 大文本框留住换行（卡片/Markdown 显示时再压成一行）
      n.path = pth;   // webai 节点没有目标栏 ⇒ 一直是空串（它本来就没有真实文件路径）
      // 给 AI 看的那几栏：原样存（情节是给人/给 AI 读的多行文本，不折叠空白；卡片和 Markdown 会自己压成一行）
      xrows.forEach(x => { n[x.key] = String(x.el.value == null ? '' : x.el.value).trim(); });
      // 素材性质不是"待生成"时，「生成的文件名」栏是藏起来的 —— 存进去的必须是空
      // （别让一个"已有素材 · 参考"节点莫名其妙带个生成文件名；老图无 mode 也走这里清掉）
      const mx = xrows.filter(x => x.key === 'mode')[0];
      const mvNow = String(mx && mx.el ? mx.el.value : '').trim();
      if (mx && mvNow !== FLOW_MODE_GEN) {
        (t.dirs || []).forEach(f => { n[f.key] = ''; });
      }
      // 反过来（2026-09-23 第十轮）：待生成的节点**没有现成素材路径**，路径栏藏起来了 ⇒ 存进去的必须是空
      if (mx && mvNow === FLOW_MODE_GEN && r3) {
        n.path = '';
      }
      sel = { type: 'node', id: n.id };
      save(); closeDialog(); render();
      let msg = isPreset ? '已保存 —— 双击这个节点就把这套做法摊到预览面板'
        : isWebAi ? '已保存 —— 双击这个节点就打开顶栏那个同款的网页版窗口'
          : mx && mvNow === FLOW_MODE_GEN
            ? (String(n.fname || '').trim() || String(flowDirOf(n)).trim()
                ? '已保存 —— 待生成' + (String(n.fname || '').trim() ? '「' + String(n.fname).trim() + '」' : '（还没填文件名）')
                  + (String(flowDirOf(n)).trim() ? '，存到 ' + flowDirSeg(flowDirOf(n)) + (String(n.dir || '').trim() ? '' : '（跟随项目文件夹）') : '')
                : '已保存（还没填生成的文件名 —— 右键编辑 → 「生成的文件名」）')
            : !pth ? ('已保存（还没填' + (isUrl ? '地址' : isApp ? '程序' : '路径') + '）')
              : isUrl ? '已保存 —— 双击这个节点就在预览面板里打开它'
                : isApp ? '已保存 —— 双击这个节点就打开这个软件'
                  : '已保存 —— 双击这个节点就能打开';
      // 内容节点还填了"给 AI 看的栏"时补一句：这几栏是要给会话读的（⧉ Markdown 带上）
      const nAi = xrows.filter(x => {
        const v = String(x.el.value == null ? '' : x.el.value).trim();
        return v && v !== '未定';
      }).length;
      if (nAi) msg += '；给 AI 看的 ' + nAi + ' 栏也记下了（点 ⧉ Markdown 会带上）';
      say(msg);
      if (pth && isUrl) pollNet();          // 地址不是文件，别拿去查文件状态
      if (pth && !isUrl) checkPaths();
    }
    if (newBtn) newBtn.addEventListener('click', async () => {
      const p = r3 ? r3.inp.value.trim() : '';
      if (!flowPathOk(p)) { setStat('⚠ 先写完整路径再新建', 'bad'); return; }
      const F = window.app && window.app.file;
      if (!F || !F.write) { setStat('（宿主还没重启过：重启一次 GUI 才能写文件）', 'warn'); return; }
      const r = await F.write(p, '');
      if (r && r.ok) { pathStat[p] = { exists: true, size: 0 }; setStat('✓ 已新建：' + p, 'ok'); newBtn.style.display = 'none'; render(); }
      else setStat('⚠ ' + ((r && r.err) || '新建失败'), 'bad');
    });
    cancel.addEventListener('click', () => {
      // 新建出来的节点，如果用户一个字没改就取消了 —— 那就当没建过（免得画布上留一堆空节点）
      // 工具节点建出来就带默认目标（地址/快捷方式），所以判据是"所有字段都还等于打开时的值"
      // （含新加的那几栏：情节 / 用什么方式生成 / 用途）
      const changed = r1.inp.value.trim() !== before.name
        || (r2 ? r2.inp.value.trim() !== before.desc : false)
        || (r3 ? r3.inp.value.trim() !== before.path : false)
        || xrows.some(x => String(x.el.value == null ? '' : x.el.value).trim() !== String(before[x.key] || '').trim());
      if (isNew && !changed) {
        g.nodes = g.nodes.filter(x => x.id !== n.id);
        g.edges = g.edges.filter(e => e.from !== n.id && e.to !== n.id);
        sel = null; closeDialog(); save(); render(); say('没建（取消掉了）');
        return;
      }
      closeDialog();
    });
    ok.addEventListener('click', commit);
    box.addEventListener('mousedown', (ev) => { if (ev.target === box) closeDialog(); });
    // Enter = 保存 / Esc = 取消；并且把按键截在弹框里（别让画布的 Delete 抢走 Backspace）
    box.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      // ⚠ 多行文本框（情节 / 用途）里的回车是"换行"，不是"保存" ——
      //   不判这一下，情节刚敲一行就被保存关窗了（新加字段时最容易漏的一处）
      const inTextarea = !!(ev.target && ev.target.tagName === 'TEXTAREA');
      if (ev.key === 'Enter' && !inTextarea) { ev.preventDefault(); commit(); }
      else if (ev.key === 'Escape') { ev.preventDefault(); closeDialog(); }
    });
    refreshStat();
    setTimeout(() => { try { r1.inp.focus(); r1.inp.select(); } catch (e) { wbWarn(e) } }, 0);
  }
  // 新建节点的落点：同一个位置连着建好几个会叠成一摞（看着像只建了一个）。按 190×64 的格子
  // 依次试右 / 下 / 左 / 上 / 斜角，找第一个不压着已有节点的位置；用户想摆哪自己拖。
  const FLOW_SPOTS = [[0, 0], [212, 0], [0, 116], [-212, 0], [0, -116], [212, 116], [-212, 116], [212, -116], [-212, -116], [424, 0], [0, 232], [-424, 0], [0, -232]];
  function flowFreeSpot(wx, wy) {
    const busy = (x, y) => g.nodes.some(n => Math.abs(n.x - x) < 170 && Math.abs(n.y - y) < 60);
    for (const d of FLOW_SPOTS) {
      const x = Math.round(wx) + d[0], y = Math.round(wy) + d[1];
      if (!busy(x, y)) return { x: x, y: y };
    }
    return { x: Math.round(wx), y: Math.round(wy) };
  }
  function addNode(typeId, wx, wy) {
    const t = flowType(typeId);
    const spot = flowFreeSpot(wx, wy);
    const n = {
      id: 'n' + Date.now().toString(36) + (seq++),
      type: t.id, name: t.newName, desc: '',
      // 工具节点建出来就带"默认目标"：控制台/工作台=本机地址，剪映/OBS=桌面快捷方式。
      // 这样点一下「＋ 节点 ▾ → ComfyUI 工作台」就能直接双击用，想改再右键编辑。
      path: t.path || t.url || '',
      x: spot.x, y: spot.y
    };
    // 类型表里声明了默认值的栏（用途 / 段落 / 预览形式 / 默认干什么）在建节点时就落上去：
    //   这样卡片上立刻能看出"这是个什么节点"（用户要的"字段要精准"），而不是等用户编辑一遍才有字。
    //   全是老字段名（use / seg / preview / duty…），老图不受影响。
    const defs = flowTypeDefaults(t);
    Object.keys(defs).forEach(k => { if (n[k] == null) n[k] = defs[k]; });
    g.nodes.push(n);
    sel = { type: 'node', id: n.id };
    save(); render();
    openDialog(n, true);   // 新建后直接把编辑框打开：名称/描述/路径一次填完（以前是就地改标题）
  }
  function removeSel() {
    if (!sel) { say('先点一个节点或线选中它'); return; }
    if (sel.type === 'node') {
      const t = nodeById(sel.id);
      g.nodes = g.nodes.filter(n => n.id !== sel.id);
      g.edges = g.edges.filter(e => e.from !== sel.id && e.to !== sel.id);
      say('已删除节点：' + ((t || {}).name || ''));
    } else {
      g.edges = g.edges.filter(e => e.id !== sel.id);
      say('已删除连线');
    }
    sel = null;
    save(); render();
  }
  function fit() {
    const r = viewport.getBoundingClientRect();
    if (!g.nodes.length) { view = { x: 16, y: 44, k: 1 }; applyView(); render(); return; }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    g.nodes.forEach(n => {
      const s = nodeSize(n.id);
      x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y);
      x1 = Math.max(x1, n.x + s.w); y1 = Math.max(y1, n.y + s.h);
    });
    const padT = 46, padB = 36, padX = 22;   // 上方留工具条、下方留提示行（留够，别让节点贴着提示行）
    const k = flowClampN(Math.min((r.width - padX * 2) / Math.max(1, x1 - x0), (r.height - padT - padB) / Math.max(1, y1 - y0)), 0.32, 1.3);
    view.k = k;
    view.x = Math.round((r.width - (x1 - x0) * k) / 2 - x0 * k);
    view.y = Math.round(padT + ((r.height - padT - padB) - (y1 - y0) * k) / 2 - y0 * k);
    applyView(); render();
  }
  // 整理成列：按连线做一次拓扑分层（深度 = 第几列），列内按当前 y 排 —— 图有环也能收敛
  function tidy() {
    const indeg = {}, adj = {};
    g.nodes.forEach(n => { indeg[n.id] = 0; adj[n.id] = []; });
    g.edges.forEach(e => {
      if (adj[e.from] && indeg[e.to] != null) { adj[e.from].push(e.to); indeg[e.to]++; }
    });
    const depth = {};
    const q = g.nodes.filter(n => !indeg[n.id]).map(n => n.id);
    q.forEach(id => { depth[id] = 0; });
    let maxD = 0;
    while (q.length) {
      const id = q.shift();
      adj[id].forEach(t => {
        depth[t] = Math.max(depth[t] == null ? 0 : depth[t], depth[id] + 1);
        maxD = Math.max(maxD, depth[t]);
        if (--indeg[t] === 0) q.push(t);
      });
    }
    const restCol = maxD + 1;   // 环里/孤立但没入度的节点统一放最后一列
    g.nodes.forEach(n => { if (depth[n.id] == null) depth[n.id] = restCol; });
    const rows = {};
    g.nodes
      .slice()
      .sort((a, b) => (depth[a.id] - depth[b.id]) || (a.y - b.y) || (a.x - b.x))
      .forEach(n => {
        const c = depth[n.id];
        rows[c] = rows[c] || 0;
        n.x = 20 + c * 208;
        n.y = 18 + rows[c] * 118;
        rows[c]++;
      });
    save(); fit();
    say('已按连线顺序排成 ' + (restCol + 1) + ' 列');
  }
  // ---- 「⧉ Markdown」：固定四节 + 附录（用户 2026-09-21 定的结构）----
  // 为什么是这四节、为什么顺序不能动：这份文本是**递给 AI 会话的活**（画布 → 会话的唯一通道），
  //   会话按「时间线 → 方式链 → 依据 → 指令」就能知道"成片有哪几段、每段怎么产出来、依据是什么、照哪段指令做"。
  //   哪一节没内容也得印出来（写「（空）」）—— 少一节，会话就以为那份信息"不存在"而不是"还没填"。
  // 附录那份节点清单（按画布上的先后编号）保留的是"逐个节点"的完整档案（路径、状态、接线口、每个字段），
  //   会话照着它才知道每个节点对应磁盘上哪个文件、那个文件现在在不在。
  function toMarkdown() {
    const idx = {};
    g.nodes.forEach((n, i) => { idx[n.id] = i + 1; });
    const outs = {}, inns = {};
    g.edges.forEach(e => {
      (outs[e.from] = outs[e.from] || []).push(e.to);
      (inns[e.to] = inns[e.to] || []).push(e.from);
    });
    const nm = (n, t) => (n.name || t.newName);
    const tag = (n, t) => flowCatOf(t).name.replace('节点', '') + ' · ' + t.name;
    // 主线顺序 = 卡片角标用的那一份（flowSeqOrder）⇒ 角标 ① 和这里的第一段永远是同一个节点
    const spine = flowSeqOrder(g).map(id => nodeById(id)).filter(Boolean);
    const spineNo = {};
    spine.forEach((n, i) => { spineNo[n.id] = flowNum(i); });
    const lines = ['# ' + (meta.title || pid), ''];   // 标题不再重复一遍图名（2026-09-26 用户："内容太多了"）
    // ── ① 成片时间线 ───────────────────────────────────────────────
    lines.push('## 成片时间线');
    if (!spine.length) lines.push('（空）');
    spine.forEach(n => {
      const t = flowType(n.type);
      const seg = String(n.seg || '').trim() || t.name;                 // 段定义（没填就用类型名兜底）
      const secs = FLOW_SUB_FMT.secs(n) || '秒数未填';                   // 秒数（允许只填一头，见 FLOW_SUB_FMT）
      // 产出方式**认连线**（2026-09-26 用户点名改：这个字段本来就是靠连线得到的，不该再问一遍）
      const hc = flowHowChain(g, n.id);
      const how = hc.length ? hc.map(x => (x.name || flowType(x.type).newName)).join(' → ') : '产出方式未填';
      // 一行说清这一段：编号 + 名字 + 类型 + 段落/秒数（**填了才写**）+ 产出方式（认连线）+ 定性栏（用途/来源…）
      //   ⚠ 上面 seg/secs/how 那几行现在用不上了，留着不动（少改多行注释）；下面自成一套 bits。
      const bits = [];
      if (String(n.seg || '').trim()) bits.push('段落：' + String(n.seg).trim());
      const secs2 = FLOW_SUB_FMT.secs(n);
      if (secs2) bits.push(secs2);
      const hc2 = flowHowChain(g, n.id);
      if (hc2.length) bits.push('产出方式：**' + hc2.map(x => (x.name || flowType(x.type).newName)).join(' → ') + '**');
      const inline = flowFieldLines(n, t).filter(x => x.raw && x.kind !== 'num'
        && ['plot', 'prompt', 'purpose', 'mode', 'fname', 'dir', 'format', 'seg'].indexOf(x.key) < 0);
      inline.forEach(x => bits.push(x.label + '：' + x.raw));
      lines.push('- ' + spineNo[n.id] + ' **' + nm(n, t) + '**（' + tag(n, t) + '）' + (bits.length ? ' — ' + bits.join(' · ') : ''));
      if (n.desc) lines.push('  - 要求：' + flowOneLine(n.desc));         // 描述 = 那栏"要求"（大文本框，可能多行）
      const prod = flowProdLine(n, t);                                    // 产物：待生成 ⇒ 一行完整路径（老版印四行）
      if (prod) lines.push('  - 产物：' + prod);
      const fl = flowFieldLines(n, t).filter(x => x.kind !== 'num');      // 秒数上面已经写过了，别再重复
      // 字段不再逐条印（2026-09-26 收敛成上面那一行的内联定性栏 + 「要求：/产物：」两行）
      // 路径并进上面那行「产物：」了（待生成会把 "文件夹 + 文件名 + 格式" 拼成一条完整路径）
    });
    lines.push('');
    // ── ② 方式链（一个主线节点一条链，链内从左到右 ①②③）────────────────
    // （「方式链」这一节 2026-09-26 已合并进「成片时间线」那行的「产出方式：」——用户："内容太多了"）
    let chainNo = 0, chainAny = false;
    spine.forEach(n => {
      const chain = flowHowChain(g, n.id);
      if (!chain.length) return;
      chainAny = true;
      const letter = String.fromCharCode(65 + (chainNo++));               // A / B / C…
      const parts = chain.map((x, i) => flowNum(i) + ' **' + nm(x, flowType(x.type)) + '**（'
        + flowCatOf(flowType(x.type)).name.replace('节点', '') + '）');
      parts.push(flowNum(chain.length) + ' **' + nm(n, flowType(n.type)) + '**（成片这一段）');
      // 方式链不再单独导出（同上：已并进时间线那一行）
    });
    void chainAny;
    lines.push('');
    // ── ③ 依据 / 素材 ───────────────────────────────────────────────
    // 「依据/素材」标题等内容收集完再印（空的时候只留一行「依据/素材：无」；⚠ 别写在 const depLines 前面 —— TDZ 会抛异常、整个导出变空）
    const depLines = [];
    g.edges.forEach(e => {
      const a = nodeById(e.from), b = nodeById(e.to);
      if (!a || !b) return;
      if (flowWireKind(e, a, b) !== 'dep') return;                       // 只有"依据线"进这一节
      depLines.push('- ' + (spineNo[b.id] ? spineNo[b.id] + ' ' : '') + '**' + nm(b, flowType(b.type)) + '** 的依据 → **'
        + nm(a, flowType(a.type)) + '**（' + tag(a, flowType(a.type)) + '）' + (a.path ? '：`' + a.path + '`' : ''));
    });
    // 没接进主线的素材也列出来（不然会话会以为"图里没有它"，而这些往往正是要用的料）
    const loose = g.nodes.filter(n => flowCatOf(flowType(n.type)).id === 'content' && !spineNo[n.id]);
    loose.forEach(n => depLines.push('- 不在主线上的内容节点：**' + nm(n, flowType(n.type)) + '**（'
      + tag(n, flowType(n.type)) + '）' + (n.desc ? ' — ' + flowOneLine(n.desc) : '') + (n.path ? '：`' + n.path + '`' : '')));
    lines.push(depLines.length ? '## 依据/素材' : '依据/素材：无');
    depLines.forEach(x => lines.push(x));
    lines.push('');
    // ── ④ 指令（会话照做的那几段话：情节/提示词、指令模板）────────────────
    // 「指令」标题**等内容收集完再印**（空的时候只留一行「指令：无」）
    const cmdKeys = ['plot', 'prompt', 'purpose'];   // purpose（HTML 的「要做什么」）也归"照做的东西"
    const cmdLines = [];
    spine.concat(g.nodes.filter(n => !spineNo[n.id])).forEach(n => {
      const t = flowType(n.type);
      flowFieldLines(n, t).forEach(x => {
        if (cmdKeys.indexOf(x.key) < 0 || !x.raw) return;
        const pre = spineNo[n.id] ? spineNo[n.id] + ' ' : '';
        cmdLines.push('- ' + pre + '**' + nm(n, t) + '** · ' + x.label + '：' + x.raw);
      });
      // 预设节点：步骤清单也属于"照做的东西"，跟在指令后面（一行一步，编号重排，不会出现双序号）
      if (t.kind === 'preset') {
        const st = flowPresetSteps(n.steps);
        if (st.length) {
          cmdLines.push('- **' + nm(n, t) + '** · 步骤清单：');
          st.forEach((s, i) => cmdLines.push('  ' + (i + 1) + '. ' + s));
        }
      }
    });
    lines.push(cmdLines.length ? '## 指令' : '指令：无');
    cmdLines.forEach(x => lines.push(x));
    lines.push('');
    // ── 附录：节点清单（逐个节点的完整档案 —— 老结构原样保留，只把字段换成新的那套）────
    // （附录「节点清单」已停用 ⇒ 改成末尾一行「工具：」+ 一行「其他节点：」）
    [].forEach((n, i) => {   // 2026-09-26：附录"逐节点档案"整块停用（时间线/依据/指令里已经交代过，重复）
      const to = (outs[n.id] || []).filter(t => idx[t]).map(t => idx[t] + '. ' + ((nodeById(t) || {}).name || '')).join('、');
      const t = flowType(n.type);
      const cat = flowCatOf(t);
      lines.push((i + 1) + '. **' + nm(n, t) + '**（' + cat.name + ' · ' + t.name + '）'
        + (n.desc ? ' — ' + flowOneLine(n.desc) : '') + (to ? '  → ' + to : ''));
      // 内容节点那几栏（情节 / 段落 / 用途 / 指令模板）**必须进 Markdown**：
      //   用户要的语义就是"这个节点连到哪个工具节点 = 告诉正在用工作流的 AI 会话用那个工具、按这份情节生成"，
      //   而画布把话递给会话的唯一通道就是这份 Markdown（⧉ 按钮）—— 不写进来，那几栏就等于只有人看得见。
      flowFieldLines(n, t).forEach(x => lines.push('   - ' + x.label + '：' + x.raw));
      // 目标按类型换称呼：文件类=文件 / 网页类=地址（带端口状态）/ 软件类=程序
      if (n.path) {
        const lab = t.kind === 'url' ? '地址' : t.kind === 'app' ? '程序' : '文件';
        lines.push('   - ' + lab + '：`' + n.path + '`' + pathMark(n, t));
      }
      // 口开在哪几面也写进去：AI 看这份 Markdown 才知道"控制台在上下、工作台上下都能接"
      const sd = flowSides(t).map(s => ({ l: '左', r: '右', t: '上', b: '下' }[s])).join('/');
      if (sd !== '左/右') lines.push('   - 接线口：' + sd);
      // 这个节点在主线上的话，把它的编号也交代一句（会话就能把附录和「成片时间线」对上）
      if (spineNo[n.id]) lines.push('   - 主线位置：第 ' + spineNo[n.id] + ' 段');
    });
    lines.push('');
    // ── 末尾只留两行"还有哪些节点"（2026-09-26 用户点名砍掉逐节点档案）──
    //   工具：写清"拿它干什么"（会话才知道豆包擅长什么）；其他节点：只剩**上面一个字都没提到**的（提醒别漏了它）。
    const toolNodes = g.nodes.filter(n => {
      const c = flowCatOf(flowType(n.type)).id;
      return (c === 'tool' || c === 'method') && String(n.duty || n.desc || '').trim();
    });
    if (toolNodes.length) {
      lines.push('工具：' + toolNodes.map(n => nm(n, flowType(n.type)) + '（' + flowOneLine(n.duty || n.desc) + '）').join('、'));
    }
    const restNodes = g.nodes.filter(n => {
      if (spineNo[n.id]) return false;
      if (toolNodes.indexOf(n) >= 0) return false;
      if (flowCatOf(flowType(n.type)).id === 'content') return false;
      return true;
    });
    if (restNodes.length) {
      lines.push('其他节点：' + restNodes.map(n => nm(n, flowType(n.type)) + '（' + tag(n, flowType(n.type)) + '）'
        + (n.path ? ' `' + n.path + '`' : '')).join('、'));
    }
    // （线型图例已砍：那是讲界面的；会话看"在哪一节"就知道是方式线还是依据线）
    return lines.join('\n');
  }
  // 路径后面那个状态记号（附录和「成片时间线」共用）：文件类看 pathStat，网页类看端口探测
  // 「产物」那一行（2026-09-26 用户点名收敛）：待生成 ⇒ 把 "文件夹 + 文件名 + 格式" 拼成**一条完整路径**（老版印四行）；
  //   已有素材/参考 ⇒ 一条路径 + 状态记号；两样都没有 ⇒ 空串（这一行不出现）。
  function flowProdLine(n, t) {
    if (String(n.mode || '').trim() === FLOW_MODE_GEN) {
      const f = String(n.fname || '').trim();
      const ext = flowFmtExt(n, t);
      const name = f ? (f + (ext ? '.' + ext : '')) : '';
      const dir = flowDirOf(n);   // ★跟随项目文件夹★：留空就是项目文件夹（见 flowDirOf 注释）
      const full = dir ? (name ? dir + '\\' + name : dir + '\\') : name;
      return '`' + (full || '（还没填生成的文件名/文件夹）') + '`（待生成'
        + (String(n.format || '').trim() ? ' · ' + String(n.format).trim() : '') + '）';
    }
    if (n.path) return '`' + n.path + '`' + pathMark(n, t);
    return '';
  }
  function pathMark(n, t) {
    if (!n.path) return '';
    if (t.kind === 'url') {
      const pp = flowUrlPort(n.path) || t.probe;
      const ns = pp ? netStat[pp.host + ':' + pp.port] : null;
      return !ns ? '' : (ns.open ? ' ✓ 在跑' : ' ● 没运作');
    }
    const st = pathStat[n.path];
    return st ? (st.exists ? (st.isDir ? ' ⚠ 是文件夹' : ' ✓') : ' ⚠ 找不到') : '';
  }
  // 兜底：两路剪贴板都失败（窗口没聚焦时 execCommand('copy') 会被拒）就把内容摆出来让人自己 Ctrl+C。
  // 2026-09-20 探针实测：隐藏窗口下 execCommand('copy') 返回 false —— 真 GUI 里通常没事，
  // 但不能让用户点了按钮"什么都没发生"，所以必须有这条兜底路径。
  function showManual(text) {
    let box = viewport.querySelector('.flow-export');
    if (!box) {
      box = el('div', 'flow-export');
      box.appendChild(el('div', 'flow-export-tip', '剪贴板用不了（窗口没聚焦）——下面全选好了，按 Ctrl+C 复制，或点关闭'));
      const ta = el('textarea', 'flow-export-ta');
      const close = el('button', 'file-refresh', '关闭');
      close.type = 'button';
      close.addEventListener('click', () => { if (box.parentNode) box.parentNode.removeChild(box); });
      box.appendChild(ta);
      box.appendChild(close);
      viewport.appendChild(box);
    }
    const ta = box.querySelector('.flow-export-ta');
    ta.value = text;
    ta.focus();
    try { ta.select(); } catch (e) { wbWarn(e) }
    say('剪贴板不可用 → 已展开手动复制框');
  }
  function exportText(kind) {
    const text = kind === 'md' ? toMarkdown() : JSON.stringify(g, null, 2);
    // 顺手把「⧉ Markdown」那份四节大纲也落进快照目录（JSON 每次保存已自动写；这份带着主线 ①②③ 顺序，AI 读起来更省事）
    if (kind === 'md') flowSnapWrite(storeKey, snapDir, 'md', text);
    const ok = () => say(kind === 'md' ? '已复制 Markdown（粘给 AI 就能落进项目信息）' : '已复制 JSON');
    // 两条路都试：navigator.clipboard 是异步新接口（真 GUI 聚焦时最稳），
    // execCommand 是老办法（file:// 下也能用，但窗口未聚焦会被拒）。
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(ok, () => { if (flowCopyText(text)) ok(); else showManual(text); });
        return;
      }
    } catch (e) { wbWarn(e) }
    if (flowCopyText(text)) ok(); else showManual(text);
  }

  // ---- 工具条动作 ----
  bar.addEventListener('mousedown', (ev) => ev.stopPropagation());   // 点工具条不当作平移画布
  bar.addEventListener('dblclick', (ev) => ev.stopPropagation());
  // 三个「＋ …节点 ▾」的点击行为已经在建按钮时挂好了（addEventListener('click', () => openAddMenu(c, b))），
  // ★「▶ 开始」：把这张画布当工单，**直接发进本场景的 AI 会话**（用户 2026-09-26 点名：
  //   「在视频全工作流标题框加一个开始按钮，点击之后就是相当于给你发信息开始跑工作流」）。
  //   以前只能手动点「⧉ Markdown」再粘过去 —— 现在一键就等于对会话说"按画布开始跑工作流"。
  //   通道：引擎 RPC `POST /api/session/prompt`（信封 `{type:'client-request',rpcId,method,payload:{args:{request}}}`，
  //   契约见 DSH `packages/api/session-controller/src/commands.ts` 的 `prompt()` 与 `types.ts` 的 SessionPromptRequest）。
  //   ⚠ 必须在**那个 harness webview 里**发：它带着 3080 的同源 cookie；渲染层自己 fetch 会被 CORS/凭据挡。
  //   发不出去（没绑会话 / 面板没加载 / 接口改版）⇒ 退回"复制到剪贴板"并**明说原因**，绝不静默失败。
  // 「你是哪条会话？」：**在那个 webview 里问它自己**，不走场景 json ——
  //   ① 主窗口 URL 不带 `?scene=`（只有分离窗口才有，见 panelPartition），靠场景 json 拿 sessionId 在真 GUI 里会取空；
  //   ② 面板真正"钉着哪条会话"只有它自己知道（注入脚本把绑定写进它自己的分区 localStorage）。
  //   三个来源挨个试：引擎壳的 `dsh.sessions.current` → 绑定键 `app_pin_bind*` → URL 里的 session-xxxx。
  const ASK_ID_JS = '(function(){var out={id:"",from:""};try{'
    + 'var v=localStorage.getItem("dsh.sessions.current");'
    + 'if(v){try{v=JSON.parse(v);}catch(e){}var t=(v&&typeof v==="object")?(v.sessionId||v.id||(v.value&&v.value.sessionId)):v;'
    + 'if(t){out.id=String(t);out.from="dsh.sessions.current";}}'
    + 'if(!out.id){for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i);if(String(k).indexOf("app_pin_bind")!==0)continue;'
    + 'var m=String(localStorage.getItem(k)||"").match(/session-[0-9a-fA-F-]{8,}/);if(m){out.id=m[0];out.from=k;break;}}}'
    + 'if(!out.id){var m2=String(location.href+location.search).match(/session-[0-9a-fA-F-]{8,}/);if(m2){out.id=m2[0];out.from="url";}}'
    + '}catch(e){out.err=String(e);}return out;})()';
  // 本场景的对话窗口 = 分区名 `persist:harness-panel-*`（panelPartition 定的，见上面 harness 那节）。
  // ⚠ 一个场景挂多个 AI 面板时，取**第一个能读出会话 id** 的那个（要精确指定得给画布面板加个字段，先不做）。
  // ★2026-09-29 修（用户报：「▶ 开始」把工单发到<客户>场景的会话去了）★
  //   病根：这里原来是**问那个 webview 自己"你现在显示哪条会话"**，再往那条发 ——
  //   只要 AI 面板被切到过别的会话（实测切到了<客户> OA 那条），工单就会**悄无声息地跑进别的场景**。
  //   现在改成：**目标会话只认本场景 json 里 AI 面板声明的 sessionId**（scenarios/<场景>.json 的 panels[].sessionId）。
  //   webview 只当**发请求的通道**（它带 3080 的同源 cookie）——面板当前显示哪条，不影响投递目标；
  //   两者不一致时**照样发进声明的会话**，并在提示里明说（别再让这种事无声无息）。
  async function flowSceneSession() {
    const scene = String((meta && meta.scenario) || '');
    if (!scene) return { err: '这个画布面板没带场景标记（meta.scenario 为空），没法确定该发给哪条会话' };
    let sc = null;
    try { sc = await window.app.getScenario(scene); } catch (e) { return { err: '读场景配置失败：' + String((e && e.message) || e) }; }
    const ai = (((sc || {}).panels) || []).filter(function (p) { return p && p.type === 'harness' && p.sessionId; });
    if (!ai.length) return { err: '场景「' + scene + '」里没有绑定会话的 AI 面板' };
    const want = String(ai[0].sessionId);
    const title = String(ai[0].title || ai[0].sessionTitle || 'AI');
    const wvs = [].slice.call(document.querySelectorAll('webview'));
    const partOf = function (w) { return String(w.getAttribute('partition') || ''); };
    const wv = wvs.filter(function (w) { return partOf(w) === 'persist:harness-panel-' + ai[0].id; })[0]        // ① 本场景那个 AI 面板
      || wvs.filter(function (w) { return partOf(w).indexOf('persist:harness-panel-') === 0; })[0]              // ② 别的 harness 面板（只当通道）
      || wvs.filter(function (w) { return partOf(w) === 'persist:harness'; })[0];                               // ③ 共用分区
    if (!wv) return { err: '本场景的 AI 面板还没加载出来（它是发消息的通道）' };
    let showing = '';
    try { const r0 = await wv.executeJavaScript(ASK_ID_JS, true); showing = String((r0 && r0.id) || ''); } catch (e) { wbWarn(e) }
    return { wv: wv, sessionId: want, title: title, showing: showing, mismatch: !!showing && showing !== want };
  }
  async function flowSendToSession(text) {
    const live = await flowSceneSession();
    if (live.err) return { ok: false, why: live.err };
    const rid = 'canvas-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    const env = {
      type: 'client-request', rpcId: rid, method: 'session/prompt',
      payload: { args: { request: { requestId: rid, sessionId: live.sessionId, mode: 'queue', content: [{ type: 'text', text: text }] } } },
    };
    const js = '(function(){var b=' + JSON.stringify(env) + ';'
      + 'return fetch("/api/session/prompt",{method:"POST",credentials:"same-origin",headers:{"content-type":"application/json"},body:JSON.stringify(b)})'
      + '.then(function(r){return r.text().then(function(t){return {status:r.status,body:String(t).slice(0,240)};});},'
      + 'function(e){return {err:String(e)};});})()';
    let res = null;
    try { res = await live.wv.executeJavaScript(js, true); }
    catch (e) { return { ok: false, why: '那个窗口里执行不了：' + String((e && e.message) || e) }; }
    if (!res || res.err) return { ok: false, why: '窗口内 fetch 没成：' + String((res && res.err) || '无返回') };
    if (res.status === 200 && /"accepted"\s*:\s*true/.test(String(res.body || ''))) return { ok: true, title: live.title, sessionId: live.sessionId, showing: live.showing, mismatch: live.mismatch, wv: live.wv };
    return { ok: false, why: 'HTTP ' + res.status + ' ' + String(res.body || '').slice(0, 150) };
  }
  // ★发完发现"面板显示的不是本场景会话"时，用它现成的「状态小字」入口解绑重找 ★
  //   （renderers.harness 里 diag 的点击 = 清 app_pin_bind_v2:<面板id> + reload ⇒ 面板按场景 json 重钉会话）
  //   不重复实现重绑逻辑，只复用那一个入口（一个功能只留一处实现）。
  function flowRebindPanel(wv) {
    try {
      let host = wv;
      for (let i = 0; i < 6 && host && host.parentElement; i++) {
        host = host.parentElement;
        const d = host.querySelector ? host.querySelector('.harness-diag') : null;
        if (d && d.click) { d.click(); return true; }
      }
    } catch (e) { wbWarn(e) }
    return false;
  }
  const startBtn = mkBtn('▶ 开始', '把这张画布当工单，**直接发进本场景的 AI 会话** —— 等于对那个会话说"按画布开始跑工作流"');
  startBtn.dataset.act = 'start';
  startBtn.style.color = 'var(--ok)';
  startBtn.style.fontWeight = '600';
  startBtn.addEventListener('click', () => {
    const text = '按画布开始跑工作流（画布「' + (meta.title || pid) + '」）。下面是这张工单：\n\n' + toMarkdown();
    const label = startBtn.textContent;
    startBtn.disabled = true;
    startBtn.textContent = '⏳ 发送中…';
    const done = (msg) => { startBtn.disabled = false; startBtn.textContent = label; say(msg); };
    // 发不进去时的兜底：和「⧉ Markdown」同一套三条路（真剪贴板 → execCommand → 手动复制框）
    const fallbackCopy = (why) => {
      const hit = () => done('⚠ 没发进会话（' + why + '）→ 工单已复制，粘给会话即可');
      const miss = () => { const okc = flowCopyText(text); if (okc) hit(); else { showManual(text); done('⛔ 没发进会话（' + why + '），复制也没成 → 手动复制框已打开'); } };
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).then(hit, miss); return; }
      } catch (e) { wbWarn(e) }
      miss();
    };
    flowSendToSession(text).then(r => {
      if (r.ok) {
        const healed = (r.mismatch && r.wv) ? flowRebindPanel(r.wv) : false;
        done('✅ 已把工单发进本场景的会话「' + r.title + '」'
          + (r.mismatch ? '（⚠ 那个 AI 面板刚才显示的是另一条会话 …' + String(r.showing).slice(-8)
            + (healed ? '，已顺手让它重绑回本场景的会话' : '，工单照样发进了场景绑定的会话 —— 点它标题右侧状态小字可重绑') + '）' : '')
          + ' —— 它开工了，去那个面板看进度');
        return;
      }
      fallbackCopy(r.why);
    }, e => fallbackCopy(String((e && e.message) || e)));
  });
  // 放**面板标题框**里（用户点名「在视频全工作流标题框加一个开始按钮」）：head 就是那行标题，
  //   renderer.js 的 `fn(body, p, head)` 每个渲染器都收得到（harness 面板的「🔄 重新加载」也挂这儿）。
  //   探针/老壳没给 head 时退回工具栏最前面，保证按钮永远在。
  if (head && head.appendChild) head.appendChild(startBtn);
  else bar.insertBefore(startBtn, bar.firstChild);
  // ★「⟳ 刷新画布」（用户 2026-09-26 点名：加在「▶ 开始」右边）——手动重读画布图并重绘。
  //   会话刚写过新图时点它（不用等 5 秒看门狗）；没有新图就按当前图重画一遍。
  const refBtn = mkBtn('⟳ 刷新画布', '重新读一次画布图并重绘：会话刚写过新图时点它；没有新图就按当前图重画一遍');
  refBtn.dataset.act = 'refresh';
  refBtn.addEventListener('click', () => {
    const label = refBtn.textContent;
    refBtn.disabled = true;
    refBtn.textContent = '⏳ 刷新中…';
    flowImportLoad(storeKey, snapDir, false).then(function (r) {
      if (r && r.ok) { say('画布已装入会话写的新图（' + r.nodes + ' 个节点）⇒ 重绘'); flowRedrawUI(); return; }
      say('没有更新的画布图（' + String((r && r.why) || '') + '）⇒ 按当前图重画一遍');
      refBtn.disabled = false;
      refBtn.textContent = label;
      flowRedrawUI();
    }, function () { refBtn.disabled = false; refBtn.textContent = label; flowRedrawUI(); });
  });
  if (head && head.appendChild) head.appendChild(refBtn);
  else bar.insertBefore(refBtn, startBtn.nextSibling);
  // 这里不再有第四个"混在一起的添加入口"。
  fitBtn.addEventListener('click', fit);
  tidyBtn.addEventListener('click', () => { tidy(); });
  chkBtn.addEventListener('click', async () => {
    pathStat = {}; netStat = {}; render();
    const n = await checkPaths();
    // 端口那一轮可能正跑着（4 秒一轮 / 刚提交过）：等它收了再探，否则这次刷新会"什么都没探"、数字是 0
    for (let i = 0; i < 20 && netBusy; i++) await new Promise(r => setTimeout(r, 150));
    const m = await pollNet();
    if (disposed) return;
    if (n > 0 || m > 0) say('✓ 查完了：' + n + ' 个文件、' + m + ' 个端口（节点第三行就是状态）');
    else if (n === 0 && m === 0) say('没有要查的：节点还没填路径/地址（右键节点 → 编辑，或先加一个工具节点）');
    // n === -1：上一轮还没查完，什么都不说
  });
  mdBtn.addEventListener('click', () => exportText('md'));
  clrBtn.addEventListener('click', () => {
    if (!window.confirm('清空整张图？节点和连线都会删掉（磁盘上的文件不动，只是画布上不再显示）。')) return;
    g = { v: 2, nodes: [], edges: [] }; sel = null; save(); render();
    say('已清空（双击空白处就能加第一个节点）');
  });

  // ---- 画布：平移 / 缩放 / 新建 ----
  viewport.addEventListener('mousedown', (ev) => {
    if (ev.button !== 0) return;
    if (ev.target === viewport || ev.target === world || ev.target === svg) {
      closeMenu();
      closeBubble();          // 点画布别处 = 不打算再改这条线了，气泡收掉
      sel = null;
      render();
      dragPan = { mx: ev.clientX, my: ev.clientY, vx: view.x, vy: view.y };
      bindDrag();
      viewport.focus();
    }
  });
  viewport.addEventListener('wheel', (ev) => {
    // ⚠ 下拉菜单 / 编辑弹框自己会滚（类型菜单 8 项靠 overflow-y:auto 上下翻）——
    //   滚轮悬在它们上面时把事件还给它们（直接 return、不 preventDefault），
    //   别抢来缩放画布（否则 .flow-menu 的滚动条永远滚不动，用户 2026-09-23 报的）。
    if (ev.target && ev.target.closest && ev.target.closest('.flow-menu, .flow-dlg-box')) return;
    ev.preventDefault();
    const r = viewport.getBoundingClientRect();
    const mx = ev.clientX - r.left, my = ev.clientY - r.top;
    const old = view.k;
    const next = flowClampN(old * (ev.deltaY < 0 ? 1.12 : 1 / 1.12), 0.3, 2);
    if (next === old) return;
    // 以指针为锚点缩放：指针下的那个世界点保持不动
    view.x = mx - (mx - view.x) * (next / old);
    view.y = my - (my - view.y) * (next / old);
    view.k = next;
    applyView(); render();
  }, { passive: false });
  viewport.addEventListener('dblclick', (ev) => {
    if (ev.target !== viewport && ev.target !== world && ev.target !== svg) return;
    const c = toWorld(ev.clientX, ev.clientY);
    addNode(FLOW_TYPES[0].id, c.x - 84, c.y - 26);
  });
  // ---- 拖文件进画布 = 自动建"素材/参考"节点（2026-09-23 第七轮）----
  // 只收四类内容文件（文案/视频/图片/音频），按类型行的 exts 反向认扩展名；其它扩展名直接跳过并提示。
  // 建出来的节点：name=文件名去扩展名、path=完整路径、mode=已有素材·参考；图片自动用途=参考图。
  // 老壳没有 app.filePath（webUtils 是 Electron 新 API）⇒ 退回 File.path（老 Electron 里一样能拿到真实路径）。
  let dropDepth = 0;   // dragenter/dragleave 成对计数（鼠标从子元素上穿过会多出成对的 enter/leave）
  const dropExt = {};  // '.mp4' -> typeId（只收四类内容，html/预设/工具那些不收）
  FLOW_TYPES.forEach(t => {
    if (t.cat === 'content' && (t.exts || []).length) t.exts.forEach(e => { dropExt[e.toLowerCase()] = t.id; });
  });
  viewport.addEventListener('dragenter', (ev) => {
    ev.preventDefault();
    dropDepth++;
    viewport.classList.add('flow-drop-zone');
  });
  viewport.addEventListener('dragover', (ev) => {
    // ⚠ 不 preventDefault 就没有 drop 事件（拖放默认是"不许放"）
    ev.preventDefault();
    viewport.classList.add('flow-drop-zone');
  });
  viewport.addEventListener('dragleave', (ev) => {
    ev.preventDefault();
    if (--dropDepth <= 0) { dropDepth = 0; viewport.classList.remove('flow-drop-zone'); }
  });
  viewport.addEventListener('drop', (ev) => {
    ev.preventDefault();
    dropDepth = 0;
    viewport.classList.remove('flow-drop-zone');
    if (dlgEl) return;   // 弹框开着 = 正在编辑，拖入先忽略
    const dt = ev.dataTransfer;
    // ★路径解析：素材管理窗口（renderers['file']）是系统级拖拽（主进程 startDrag）——
    //   拖回本窗口时 drop 里的形态可能不止一种，这里通吃：
    //   ① dataTransfer.files（真 File 对象，经 app.filePath / File.path 拿路径）；
    //   ② 拿不到 files 就从 text/uri-list / text/plain 里解析完整路径（兜底）。
    const paths = [];
    const files = (dt && dt.files) || [];
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const p = (window.app && window.app.filePath) ? window.app.filePath(f) : (f.path || '');
      paths.push({ name: String(f.name || ''), path: p || '' });
    }
    if (!paths.length && dt) {
      let raw = '';
      try { raw = dt.getData('text/uri-list') || dt.getData('text/plain') || ''; } catch (e) { wbWarn(e) }
      String(raw).split(/\r?\n/).forEach(line => {
        const s = line.trim();
        if (!s) return;
        let p = s;
        if (/^file:\/\//i.test(s)) {
          try { p = decodeURIComponent(s.replace(/^file:\/\//i, '').replace(/^\/([A-Za-z]:)/, '$1').replace(/\//g, '\\')); } catch (e) { wbWarn(e) }
        }
        p = String(p).replace(/[\\/]+/g, '\\');
        if (p) paths.push({ name: p.split(/[\\/]/).pop() || '', path: p });
      });
    }
    if (!paths.length) return;
    const c = toWorld(ev.clientX, ev.clientY);
    let cx = c.x - 84, cy = c.y - 26;   // 让节点中心大致落在指针处（和双击加节点同一个习惯）
    const made = [], skipped = [];
    for (const it of paths) {
      const nm = String(it.name || '');
      const m = /\.([A-Za-z0-9]+)$/.exec(nm);
      const ext = m ? ('.' + m[1].toLowerCase()) : '';
      const tid = ext ? dropExt[ext] : null;
      if (!tid) { skipped.push(nm || '（没名字的文件）'); continue; }
      const t = flowType(tid);
      const spot = flowFreeSpot(cx, cy);
      const n = {
        id: 'n' + Date.now().toString(36) + (seq++),
        type: tid, name: nm.replace(/\.[^.]+$/, ''), desc: '',
        path: it.path, x: spot.x, y: spot.y,
        mode: FLOW_MODE_REF
      };
      if (tid === 'image') n.use = '参考图';   // 图片拖进来的默认用途（不弹框，直接给个合理的）
      g.nodes.push(n);
      made.push(n);
      cx = spot.x; cy = spot.y;               // 下一个文件从刚建的节点位置继续排开
    }
    if (made.length) {
      sel = { type: 'node', id: made[made.length - 1].id };
      save(); render();
      say('已拖入 ' + made.length + ' 个素材/参考节点'
        + (skipped.length ? '；跳过 ' + skipped.length + ' 个（' + skipped.slice(0, 2).join('、') + (skipped.length > 2 ? '…' : '') + '，只收 文案/视频/图片/音频）' : ''));
    } else if (skipped.length) {
      say('拖入的文件都不是画布收的类型（文案/视频/图片/音频）：' + skipped.slice(0, 3).join('、'));
    }
  });
  // 空白右键 = 画布菜单（节点自己的 contextmenu 已经 stopPropagation，不会走到这儿）
  viewport.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    if (dlgEl) return;
    const c = toWorld(ev.clientX, ev.clientY);
    showMenu(ev.clientX, ev.clientY, blankMenu(c.x, c.y));
  });
  viewport.addEventListener('keydown', (ev) => {
    const tag = (ev.target && ev.target.tagName) || '';
    // 弹框/输入框里的按键归它们自己（尤其 Backspace：不然在改名时会顺手把节点删了）
    if (ev.target && (ev.target.isContentEditable || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT')) return;
    if (dlgEl) return;
    if (ev.key === 'Delete' || ev.key === 'Backspace') { ev.preventDefault(); removeSel(); }
    else if (ev.key === 'Escape') { closeMenu(); closeBubble(); sel = null; render(); }
  });

  let disposed = false;
  // 端口轮询：控制台/工作台的状态点（4 秒一轮；没有这类节点时 netTargets() 为空，等于什么都不做）
  const netTimer = setInterval(() => { if (!disposed) pollNet(); }, 4000);
  canvasInit();   // 多画布：注入标签栏样式 + 写一份清单（磁盘 <快照目录>\app.flow.<id>.canvases.json）
  render();
  // 注意：此刻面板还没被挂进 #grid（renderer.js 是「先调渲染器、再 appendChild」）——
  // 这时量到的尺寸全是 0，直接 fit() 会把缩放压到下限、位置算成负数。
  // 所以等首帧之后（元素已进 DOM、布局完成）再适配一次。
  setTimeout(() => { if (!disposed) { fit(); checkPaths(); pollNet(); } }, 0);
  return () => {   // 面板被销毁（切场景 / ⟳）时的清理：拖动中的 window 监听必须撤掉
    disposed = true;
    dragMove = dragPan = dragWire = null;
    unbindDrag();
    closeMenu(); closeDialog(); closeBubble();   // 气泡也一起收（它的定时器不清，面板销毁后还会响）
    if (toastTimer) clearTimeout(toastTimer);
    if (netTimer) clearInterval(netTimer);
    if (genTimer) clearInterval(genTimer);   // 待生成完成指示灯（4 秒一轮）也一起停
    if (runTimer) clearInterval(runTimer);   // "正在跑"闪烁（2 秒一轮）
    // 画布看门狗也一起停（不然切场景后它还在轮询 import 文件 —— check-gui 第 4 项要的就是这一句）。
    // ★多画布★ 走"当前 storeKey"这一份：切标签时旧 key 的那份已经当场 watchDetach 掉了，不会残留。
    watchDetach(storeKey);
  };
};

