// workbench-menu.mjs（2026-12-03）—— 给 dsh-pet 桌面 helper 打「工作台模式」补丁
//
// 只改 runtime/electron-helper 的构建产物，不改 dsh-pet 上游源码：
//   1. preload.js：把 DSH_PET_WORKBENCH=1 与 DSH_PET_CHAT_URL / DSH_PET_TODO_URL 暴露成 window.dshPetHost；
//   2. sprite/menu.js：工作台模式下收起「打开软件 / 余额 / 待办 / 碎碎念 / 原生对话」这类
//      工作台已有等价入口的项；再把一个「对话」入口留成**本地输入框**（弹在宠物旁，不另开窗口），
//      提交地址改到工作台的 /pet/chat（一句话投人格主会话，回复回桌面气泡）。
//      「显示位置」web 复用为「仅工作台」，只过滤 both：工作台没有网页宿主，both 会让宠物在非工作台也常驻。
//   3. sprite/input.js：工作台模式下 1 键 = 仅工作台可用，3 键（both）会让窗口在非工作台常驻，忽略。
//
// 为什么打补丁而不 fork：dsh-pet 是整包 vendor（npm 包 + 构建产物），升级走 --force 整份覆盖；
// 补丁由 工具\pet-body.mjs install 在装完依赖后自动重打，check 会核对。补丁幂等，重复跑不会叠加。
// 能力变了怎么办：升级补丁后必须重启桌面 helper（壳设置「重启身体」），旧进程还跑旧代码。
//
// 用法：
//   node 12-源码照搬\桌宠\patch\workbench-menu.mjs [--dry] [--json]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);                       // 12-源码照搬\桌宠
const VENDOR_DEFAULT = path.join(ROOT, 'dsh-pet');
const MARK = 'workbench-menu-patch';

function linesOf(text) {
  return text.split(/\r?\n/);
}

function eolOf(text) {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

/** preload：把工作台标志与对话 / 待办桥地址挂到 window.dshPetHost（contextBridge 只读暴露）。 */
function patchPreload(text) {
  const eol = eolOf(text);
  const hasHost = /exposeInMainWorld\(\s*['"]dshPetHost['"]/.test(text);
  if (hasHost) {
    // 已经是工作台版 preload：只补后来才加的 todoUrl，不重复 expose（重复会直接抛异常）
    if (text.includes('todoUrl:')) return { changed: false, text, note: 'preload 已打补丁' };
    const m = text.match(/^.*chatUrl:.*$/m);
    if (!m) return { changed: false, text, error: 'preload 的 dshPetHost 块里找不到 chatUrl 行' };
    const at = (m.index || 0) + m[0].length;
    const line = "  todoUrl: process.env.DSH_PET_TODO_URL || '',";
    return { changed: true, text: text.slice(0, at) + eol + line + text.slice(at), note: 'preload 已补 todoUrl' };
  }
  const anchor = 'const { contextBridge, ipcRenderer } = require(\'electron\');';
  const lines = linesOf(text);
  const i = lines.findIndex((l) => l.trim() === anchor);
  if (i < 0) return { changed: false, text, error: 'preload.js 找不到 contextBridge 引入行' };
  const block = [
    '',
    '// ' + MARK + '：工作台模式标志（壳在 spawn 时注入 DSH_PET_WORKBENCH=1；对话 / 待办桥地址由 DSH_PET_CHAT_URL / DSH_PET_TODO_URL 注入）',
    'contextBridge.exposeInMainWorld(\'dshPetHost\', {',
    '  workbench: process.env.DSH_PET_WORKBENCH === \'1\',',
    '  chatUrl: process.env.DSH_PET_CHAT_URL || \'\',',
    '  todoUrl: process.env.DSH_PET_TODO_URL || \'\',',
    '});',
  ];
  lines.splice(i + 1, 0, ...block);
  return { changed: true, text: lines.join(eol), note: 'preload 已打补丁' };
}

/** menu：只收起工作台已有等价入口的项；dsh-pet 独有能力保留。 */
function menuBlock() {
  return [
    '    // ' + MARK + '：只收「工作台已有」的重复入口，dsh-pet 独有能力保留。',
    '    // 收起：打开工作台 / 余额 / 待办 / 碎碎念 / 原生对话。',
    '    // 保留：配图 / 天气 / 睡觉或起来 / 动作树 / 显示位置 / 重载配置 / 回到初始位置。',
    '    if (window.dshPetHost && window.dshPetHost.workbench) {',
    '      const WORKBENCH_DROP = new Set([',
    '        \'打开软件\', \'打开网站\', \'打开 AI 设置\',',
    '        \'查看余额\', \'待办事项\', \'碎碎念\', \'对话\',',
    '      ]);',
    '      for (let i = tools.length - 1; i >= 0; i -= 1) {',
    '        if (WORKBENCH_DROP.has(tools[i] && tools[i].label)) tools.splice(i, 1);',
    '      }',
    '      // 「对话」留本地输入框：弹在宠物旁、回车投人格主会话，不打开独立场景窗口。',
    '      // 提交地址由 preload 的 chatUrl 指到工作台 /pet/chat（见 patchChatDialog）。',
    '      tools.push({ label: \'对话\', action: \'chat\' });',
    '    }',
  ];
}

/** menu 对话弹窗：提交地址改到工作台 /pet/chat，语音识别仍走 dsh-pet 自己的 /voice/hear。 */
function patchChatDialog(text) {
  if (text.includes('window.dshPetHost.chatUrl') || text.includes('workbench-chat-url')) {
    return { changed: false, text, note: '对话提交地址已打补丁' };
  }
  const old = '      baseUrl: BASE + \'/chat\',';
  const neu = [
    '      // workbench-chat-url：工作台注入 chatUrl 时，输入框把这句话投给工作台人格主会话；没注入退回壳桥 /pet/chat（旧行为）',
    '      baseUrl: (window.dshPetHost && window.dshPetHost.chatUrl) || \'http://127.0.0.1:31239/pet/chat\',',
    '      hearUrl: BASE + \'/voice/hear\',',
  ].join(eolOf(text));
  if (!text.includes(old)) {
    // 已打补丁但旧行不在（例如上游改了写法）：不重复加，交给 check 报错
    return { changed: false, text, error: 'menu.js 的 showChatFromMenu 找不到 baseUrl: BASE + \'/chat\' 锚点' };
  }
  return { changed: true, text: text.replace(old, neu), note: '对话提交地址已打补丁' };
}

/** 旧 clickLabel 补丁的回收：改成本地输入框后不再需要「借已注册 label 上报」。 */
function revertMenuClick(text) {
  if (!text.includes('// workbench-menu-patch: clickLabel')) return { changed: false, text };
  const re = /[ \t]*\/\/ workbench-menu-patch: clickLabel[^\r\n]*\r?\n[ \t]*S\.postAction\(BASE \+ '\/menu\/click', \{ owner: leaf\.owner, label: leaf\.clickLabel \|\| leaf\.label, pet: this\.pet\.id \}\)\.catch\(\(\) => \{/;
  if (!re.test(text)) return { changed: false, text, error: 'menu.js 的 clickLabel 补丁块找不到' };
  return {
    changed: true,
    text: text.replace(re, "    S.postAction(BASE + '/menu/click', { owner: leaf.owner, label: leaf.label, pet: this.pet.id }).catch(() => {"),
  };
}

/**
 * 「显示位置」子菜单：工作台没有网页宿主，web 复用为「仅工作台」，只过滤 both。
 * 独立成一段、只认 S.displayMenuBranch() 调用点：不管上游菜单其它部分怎么改，这段都能单独生效。
 */
function patchDisplayMenu(text) {
  const marker = 'workbench-display-filter';
  const newFilter = /children:\s*\(branch\.children \|\| \[\]\)\.filter\(\(leaf\) => leaf\.display !== 'both'\)/;
  const oldFilter = /children:\s*\(branch\.children \|\| \[\]\)\.filter\(\(leaf\) => leaf\.display === 'desktop' \|\| leaf\.display === 'none'\)/;
  // fork 构建产物已经是新过滤（inline IIFE）或本补丁已打过：都不再重复插。
  if (newFilter.test(text)) {
    return { changed: false, text, note: '显示位置已保留仅工作台 / 仅桌面 / 都不' };
  }
  // 旧补丁只留桌面 / 都不：就地迁到新过滤，不重复插块。
  if (oldFilter.test(text)) {
    return {
      changed: true,
      text: text.replace(oldFilter, "children: (branch.children || []).filter((leaf) => leaf.display !== 'both')"),
      note: '显示位置已迁到仅工作台 / 仅桌面 / 都不',
    };
  }
  let changed = false;
  if (!text.includes('// ' + marker)) {
    const anchor = 'Object.assign(PetSprite.prototype, {';
    const i = text.indexOf(anchor);
    if (i < 0) return { changed: false, text, error: 'menu.js 找不到 PetSprite 原型装配行，无法插入显示位置过滤' };
    const block = [
      '// ' + marker + '：工作台没有网页宿主；web 复用为「仅工作台」，只过滤 both。',
      'function displayBranchForHost() {',
      '  const branch = S.displayMenuBranch();',
      '  const host = window.dshPetHost;',
      '  if (!host || !host.workbench) return branch;',
      '  return Object.assign({}, branch, {',
      "    children: branch.children.filter((item) => item.display !== 'both'),",
      '  });',
      '}',
      '',
    ].join(eolOf(text));
    text = text.slice(0, i) + block + text.slice(i);
    changed = true;
  }
  if (text.includes('S.displayMenuBranch(),')) {
    text = text.replace('S.displayMenuBranch(),', 'displayBranchForHost(),');
    changed = true;
  } else if (!text.includes('displayBranchForHost(),')) {
    return { changed, text, error: 'menu.js 找不到 S.displayMenuBranch() 调用点' };
  }
  return { changed, text, note: '显示位置保留仅工作台 / 仅桌面 / 都不' };
}

function patchDisplayAction(text) {
  const newGuard = "if (window.dshPetHost && window.dshPetHost.workbench && display === 'both') return;";
  const oldGuard = /if \(window\.dshPetHost && window\.dshPetHost\.workbench && display !== 'desktop' && display !== 'none'\) return;/;
  if (text.includes(newGuard)) return { changed: false, text, note: '显示位置动作已允许仅工作台' };
  if (oldGuard.test(text)) {
    return {
      changed: true,
      text: text.replace(oldGuard, newGuard),
      note: '显示位置动作已允许仅工作台',
    };
  }
  return { changed: false, text, note: '显示位置动作无需改' };
}

function patchMenu(text) {
  let changed = false;
  const notes = [];
  const revert = revertMenuClick(text);
  if (revert.error) return { changed: false, text, error: revert.error };
  if (revert.changed) { text = revert.text; changed = true; notes.push('收回 clickLabel'); }

  const display = patchDisplayMenu(text);
  if (display.error) return { changed, text, error: display.error };
  if (display.changed) { text = display.text; changed = true; notes.push(display.note); }
  const displayAction = patchDisplayAction(text);
  if (displayAction.changed) { text = displayAction.text; changed = true; notes.push(displayAction.note); }

  const dialog = patchChatDialog(text);
  if (dialog.error) return { changed, text, error: dialog.error };
  if (dialog.changed) { text = dialog.text; changed = true; notes.push(dialog.note); }

  // 当前运行版已经用 action 白名单收起重复入口（HIDDEN_ON_WORKBENCH），不要再插一套 label 版
  if (!text.includes('HIDDEN_ON_WORKBENCH') && !text.includes('WORKBENCH_DROP') && !text.includes('// ' + MARK + '：只收')) {
    const lines = linesOf(text);
    const anchor = lines.findIndex((l) => l.includes('// 第三方菜单项统一收在「更多」下'));
    if (anchor < 0) return { changed, text, error: 'menu.js 找不到「更多」锚点' };
    lines.splice(anchor, 0, ...menuBlock());
    text = lines.join(eolOf(text));
    changed = true;
    notes.push('菜单已收起重复入口');
  }
  return { changed, text, note: notes.length ? notes.join('；') : '菜单补丁已是最新' };
}

/** input：工作台模式忽略 3 键——both 会让窗口在非工作台时也常驻；1 键 = 仅工作台可用。 */
function patchInput(text) {
  const marker = 'workbench-display-hotkey';
  const oldGuard = "      if (window.dshPetHost && window.dshPetHost.workbench && (display === 'web' || display === 'both')) return;";
  const newGuard = "      if (window.dshPetHost && window.dshPetHost.workbench && display === 'both') return;";
  if (text.includes(oldGuard)) {
    return {
      changed: true,
      text: text.replace(oldGuard, newGuard).replace(
        '// ' + marker + '：工作台没有网页宿主，1 键（web = 仅工作台）可用，3 键（both）会让窗口在非工作台常驻，忽略。',
        '// ' + marker + '：工作台没有网页宿主；1 = 仅工作台（web 哨兵）可用，3 = both 会让窗口在非工作台时也常驻，直接忽略。'
      ),
      note: '显示位置快捷键已迁到只忽略 3',
    };
  }
  if (text.includes('// ' + marker)) return { changed: false, text, note: '显示位置快捷键已打补丁' };
  const anchor = '      this.setPetDisplay(display);';
  if (!text.includes(anchor)) return { changed: false, text, error: 'input.js 找不到 setPetDisplay(display) 调用点' };
  const neu = [
    '      // ' + marker + '：工作台没有网页宿主；1 = 仅工作台（web 哨兵）可用，3 = both 会让窗口在非工作台时也常驻，直接忽略。',
    newGuard,
    anchor,
  ].join(eolOf(text));
  return { changed: true, text: text.replace(anchor, neu), note: '显示位置快捷键已加工作台保护' };
}

/**
 * 给 vendor 打补丁。
 * @param {string} [vendorDir]
 * @param {{dryRun?:boolean}} [opts]
 * @returns {{ok:boolean, changed:boolean, items:Array<{name:string,ok:boolean,note:string}>}}
 */
export function applyWorkbenchPatch(vendorDir, opts) {
  const dir = vendorDir || VENDOR_DEFAULT;
  const dryRun = !!(opts && opts.dryRun);
  const items = [];
  const targets = [
    { file: path.join(dir, 'runtime', 'electron-helper', 'preload.js'), name: 'preload 工作台标志', fn: patchPreload },
    { file: path.join(dir, 'runtime', 'electron-helper', 'sprite', 'menu.js'), name: '桌面菜单收敛', fn: patchMenu },
    { file: path.join(dir, 'runtime', 'electron-helper', 'sprite', 'input.js'), name: '显示位置快捷键保护', fn: patchInput },
  ];
  let changed = false;
  let ok = true;
  for (const t of targets) {
    if (!fs.existsSync(t.file)) {
      items.push({ name: t.name, ok: false, note: '缺文件：' + t.file });
      ok = false;
      continue;
    }
    const before = fs.readFileSync(t.file, 'utf8');
    const r = t.fn(before);
    if (r.error) {
      items.push({ name: t.name, ok: false, note: r.error });
      ok = false;
      continue;
    }
    if (r.text !== before) {
      changed = true;
      if (!dryRun) {
        try { fs.writeFileSync(t.file, r.text, 'utf8'); }
        catch (e) { items.push({ name: t.name, ok: false, note: '写入失败：' + ((e && e.message) || e) }); ok = false; continue; }
      }
    }
    items.push({ name: t.name, ok: true, note: r.note + (dryRun && r.changed ? '（dry-run 未写）' : '') });
  }
  return { ok, changed, items };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const argv = process.argv.slice(2);
  const dry = argv.includes('--dry');
  const r = applyWorkbenchPatch(VENDOR_DEFAULT, { dryRun: dry });
  if (argv.includes('--json')) console.log(JSON.stringify(r, null, 2));
  else {
    for (const it of r.items) console.log((it.ok ? '✓ ' : '✗ ') + it.name + '：' + it.note);
    console.log(r.ok ? (r.changed ? '✓ 补丁已应用' : '✓ 补丁已是最新') : '✗ 补丁失败');
  }
  process.exitCode = r.ok ? 0 : 1;
}
