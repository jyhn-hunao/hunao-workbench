// plugin-common.mjs —— 6 个「把客户端插件装进 profile」脚本共用的五件事
//
// 为什么单独一个文件：content-tools / requirement-tools / workbench-rail / reply-route /
// social-strategy / chat-archive 六个脚本的安装骨架逐字相同（解析 --profile、定位 profile 目录、
// 读 patch、复制插件目录、从 patch 摘除），复制六份必漂移（2026-11-24 就出现过一处正则漏改）。
//
// 不抽的部分：每个插件的 patch 块内容（id / name / config）与打印文案，留在各自脚本里看。
//
// 口径：
//   · 插件在引擎启动时加载 ⇒ 装完必须重启整壳（启动.vbs），只重启引擎无效；
//   · 插件源目录里的 selfcheck.mjs 是仓库自检用，不进 profile；
//   · 摘除只删 patch 里那一段登记，插件文件保留（回滚 = 重新 --apply）。
'use strict';

import fs from 'node:fs';
import path from 'node:path';

// 1. 装到哪个 profile：--profile X > DSH_PROFILE > 脚本默认值
export function parseProfile(argv, defaultName) {
  const i = argv.indexOf('--profile');
  return String((i >= 0 ? argv[i + 1] : '') || process.env.DSH_PROFILE || defaultName);
}

// 2. profile 内的三处路径：profile 根 / 插件落地目录 / patch 文件
export function pluginPaths({ dshHome, profileName, mark }) {
  const PROFILE = path.join(dshHome, 'profiles', profileName);
  return {
    PROFILE,
    DEST: path.join(PROFILE, 'node_modules', mark),
    PATCH: path.join(PROFILE, 'cordis.patch.yml')
  };
}

// 3. 读 patch：文件不在就返回空串（调用方自己判断「profile 是否正确」）
export function patchText(patchFile) {
  return fs.existsSync(patchFile) ? fs.readFileSync(patchFile, 'utf8') : '';
}

// 4. 追加一段登记：块尾收一个换行，保证多次追加之间留空行
export function appendPatchBlock(patchFile, block) {
  const text = patchText(patchFile);
  fs.writeFileSync(patchFile, text.replace(/\s*$/u, '\n') + block, 'utf8');
}

// 5. 从 patch 摘除一段登记：按「含 name: "<mark>" 的那段 YAML 块」整块删。
//    块结构固定：`# ---- 说明` + `- insert:` + `    - id: …` + `      name: "<mark>"` [+ `      config:` + 子行]
//    ⚠ 边界只认缩进与固定前缀，不认空行：patch 里常有「本块紧跟另一条顶层 - id:」且中间没有空行
//      （2026-12-01 实测：workbench-rail 后面直接是 ui-settings-general，按空行找边界会连人家一起删）。
//      ⇒ 向上只吃「注释头 / - insert: / 4 空格 - id: / ≥6 空格子行」，向下只吃「≥6 空格子行」。
export function removePatchBlock(patchFile, mark) {
  const text = patchText(patchFile);
  if (!text.includes('name: "' + mark + '"')) return false;
  const lines = text.split('\n');
  const at = lines.findIndex((l) => l.includes('name: "' + mark + '"'));
  if (at < 0) return false;
  const upOK = (l) => /^# ----/.test(l) || /^- insert:/.test(l) || /^\s{4}- id:/.test(l) || /^\s{6,}\S/.test(l);
  let start = at;
  while (start > 0 && upOK(lines[start - 1])) start--;
  let end = at;
  while (end + 1 < lines.length && /^\s{6,}\S/.test(lines[end + 1])) end++;
  if (end + 1 < lines.length && lines[end + 1].trim() === '') end++;   // 连带块后那个空行
  lines.splice(start, end - start + 1);
  fs.writeFileSync(patchFile, lines.join('\n'), 'utf8');
  return true;
}

// 6. 复制插件源到 profile：整目录重来（删旧再拷），selfcheck.mjs 不进包
export function copyPluginDir(srcDir, destDir) {
  if (!fs.existsSync(path.join(srcDir, 'index.js'))) throw new Error('插件源不存在：' + srcDir);
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true });
  for (const f of fs.readdirSync(srcDir)) {
    if (f === 'selfcheck.mjs') continue;
    fs.copyFileSync(path.join(srcDir, f), path.join(destDir, f));
  }
}

// 7. 状态两件套：插件文件在不在 / patch 里登记没登记（六个脚本的 statusInfo 都从这两项起头）
export function installedState(destDir, patchFile, mark) {
  return {
    installed: fs.existsSync(path.join(destDir, 'index.js')),
    registered: patchText(patchFile).includes('name: "' + mark + '"')
  };
}
