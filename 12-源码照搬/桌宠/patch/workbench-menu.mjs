// workbench-menu.mjs（2026-11-27）—— 给 dsh-pet 桌面 helper 打「工作台模式」补丁
//
// 只改 runtime/electron-helper 的两个构建产物，不改 dsh-pet 上游源码：
//   1. preload.js：把 DSH_PET_WORKBENCH=1 与 DSH_PET_CHAT_URL 暴露成 window.dshPetHost；
//   2. sprite/menu.js：工作台模式下收起「打开软件 / 余额 / 待办 / 碎碎念 / 原生对话」这类
//      工作台已有等价入口的项；再把一个「对话」入口留成**本地输入框**（弹在宠物旁，不另开窗口），
//      提交地址改到工作台的 /pet/chat（一句话投人格主会话，回复回桌面气泡）。
//      dsh-pet 独有的「配图 / 显示位置 / 重载配置 / 天气 / 睡觉 / 动作树 / 回到初始位置」全部保留。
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

/** preload：把工作台标志与对话桥地址挂到 window.dshPetHost（contextBridge 只读暴露）。 */
function patchPreload(text) {
  const lines = linesOf(text);
  const eol = eolOf(text);
  const start = lines.findIndex((l) => l.includes(MARK));
  if (start >= 0) {
    // 旧补丁没有 chatUrl：在原块里补一行，不整块重写
    const end = lines.findIndex((l, i) => i > start && l.trim() === '});');
    if (end < 0) return { changed: false, text, error: 'preload 的工作台标志块找不到收口' };
    if (lines.slice(start, end + 1).some((l) => l.includes('chatUrl:'))) {
      return { changed: false, text, note: 'preload 已打补丁' };
    }
    const modeAt = lines.findIndex((l, i) => i > start && i < end && l.includes('mode:'));
    if (modeAt < 0) return { changed: false, text, error: 'preload 工作台标志块里找不到 mode 行' };
    lines.splice(modeAt + 1, 0, '  chatUrl: process.env.DSH_PET_CHAT_URL || \'\',');
    return { changed: true, text: lines.join(eol), note: 'preload 已补 chatUrl' };
  }
  const anchor = 'const { contextBridge, ipcRenderer } = require(\'electron\');';
  const i = lines.findIndex((l) => l.trim() === anchor);
  if (i < 0) return { changed: false, text, error: 'preload.js 找不到 contextBridge 引入行' };
  const block = [
    '',
    '// ' + MARK + '：工作台模式标志（壳在 spawn 时注入 DSH_PET_WORKBENCH=1；对话桥地址由 DSH_PET_CHAT_URL 注入）',
    'contextBridge.exposeInMainWorld(\'dshPetHost\', {',
    '  workbench: process.env.DSH_PET_WORKBENCH === \'1\',',
    '  mode: process.env.DSH_PET_OPEN_TARGET || \'web\',',
    '  chatUrl: process.env.DSH_PET_CHAT_URL || \'\',',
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
  const marker = '// workbench-menu-patch: 对话提交到工作台';
  if (text.includes(marker)) return { changed: false, text, note: '对话提交地址已打补丁' };
  const old = '      baseUrl: BASE + \'/chat\',';
  const neu = [
    '      ' + marker,
    '      // 工作台注入 chatUrl 时，输入框把这句话投给工作台人格主会话；没注入就退回原生（旧行为）',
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

function patchMenu(text) {
  const revert = revertMenuClick(text);
  if (revert.error) return { changed: false, text, error: revert.error };
  text = revert.text;
  const dialog = patchChatDialog(text);
  if (dialog.error) return { changed: false, text, error: dialog.error };
  text = dialog.text;
  const lines = linesOf(text);
  const start = lines.findIndex((l) => l.includes(MARK));
  const anchor = lines.findIndex((l) => l.includes('// 第三方菜单项统一收在「更多」下'));
  if (anchor < 0) return { changed: revert.changed || dialog.changed, text, error: 'menu.js 找不到「更多」锚点' };
  const eol = eolOf(text);
  const block = menuBlock();
  if (start >= 0) {
    // 已是最新补丁就不重复写，避免 install 每次报 changed。
    if (lines.slice(start, start + block.length).join('\n') === block.join('\n')) {
      return { changed: revert.changed || dialog.changed, text, note: 'menu 补丁已是最新' };
    }
    // 升级已有补丁：从 MARK 行到 if 块的收口 `    }`（4 空格缩进）整段替换，保留其余菜单项。
    // ⛔ 不能用 trim() === '}' 找收口：内层 for 的 `      }` 也会命中，会把尾巴留在文件里。
    let end = start;
    while (end < lines.length && lines[end] !== '    }') end += 1;
    if (end >= lines.length) return { changed: false, text, error: 'menu.js 的旧补丁块找不到收口' };
    lines.splice(start, end - start + 1, ...block);
    return { changed: true, text: lines.join(eol), note: 'menu 补丁已升级' };
  }
  lines.splice(anchor, 0, ...block);
  return { changed: true, text: lines.join(eol), note: 'menu 已打补丁' };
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
