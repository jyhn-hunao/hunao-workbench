// ipc/review.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 6）
//
// 自我复盘文档库（根＝<工作台>\自我复盘）：右上角浏览文档树、左上角单击预览、新建 / 编辑 / 重命名 /
// 删除进 .回收站 / 恢复 / 彻底删。搬出的 11 个通道：
// review:root / files / read / create / write / rename / delete / trash / restore / purge / empty-trash
//
// 为什么必须走主进程：渲染进程是 file:// 页面，fetch/XHR 读不了本地文件（图/视频能当子资源加载，文本不能），
// 所以目录列表、正文、写入都由这里处理；路径一律相对 REVIEW_DIR 解析并夹在本目录内。
//
// ⚠ REVIEW_DIR 常量留在 main.js（sceneCfgSvc / sceneAbilSvc 也用它），经 ctx 传入。
// ⚠ 本文件在 外壳\ipc，__dirname 不是 外壳 —— 目前本模块不需要拼路径，将来要拼用 ctx.shellDir。

const REVIEW_TEXT_EXT = /\.(md|markdown|txt|json|ya?ml|csv|log|ini|conf)$/i;
const REVIEW_MAX_BYTES = 4 * 1024 * 1024;   // 单篇上限 4 MB：超了只回前 4 MB，够看且不会把面板卡死
const REVIEW_NAME_BAD = /[<>:"/\\|?*\x00-\x1f]/;

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const path = ctx.path;
  const fs = ctx.fs;
  const warnOnce = ctx.warnOnce;
  const REVIEW_DIR = ctx.REVIEW_DIR;

  const REVIEW_TRASH_DIR = path.join(path.resolve(REVIEW_DIR), '.回收站');
  const REVIEW_TRASH_MANIFEST = path.join(REVIEW_TRASH_DIR, '_清单.json');

  // 1. 名字只允许「当前目录内的一层名字」：不带路径分隔符、不以 . 开头、不碰 Windows 保留字符。
  // 2. 新建 md/txt 时没写扩展名就补一个；重命名已有的其它类型不强行改后缀。
  function reviewSafeName(raw, kind) {
    const name = String(raw == null ? '' : raw).trim();
    if (!name) return { ok: false, err: '名字不能为空' };
    if (name === '.' || name === '..' || name.startsWith('.')) return { ok: false, err: '名字不能以 . 开头' };
    if (REVIEW_NAME_BAD.test(name)) return { ok: false, err: '名字里不能有 / \\ : * ? " < > |' };
    if (/[. ]$/.test(name)) return { ok: false, err: '名字末尾不能是空格或点' };
    if (name.length > 120) return { ok: false, err: '名字太长（最多 120 字）' };
    let out = name;
    if (kind === 'md' && !path.extname(out)) out += '.md';
    if (kind === 'txt' && !path.extname(out)) out += '.txt';
    return { ok: true, name: out };
  }

  function reviewTrashRead() {
    try {
      if (!fs.existsSync(REVIEW_TRASH_MANIFEST)) return { items: [] };
      let raw = fs.readFileSync(REVIEW_TRASH_MANIFEST, 'utf8');
      if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1);
      const j = JSON.parse(raw);
      return { items: Array.isArray(j && j.items) ? j.items : [] };
    } catch (ex) {
      return { items: [], err: '回收站清单读不出：' + String((ex && ex.message) || ex) };
    }
  }

  function reviewTrashWrite(items) {
    fs.mkdirSync(REVIEW_TRASH_DIR, { recursive: true });
    fs.writeFileSync(REVIEW_TRASH_MANIFEST, JSON.stringify({ items: items || [] }, null, 2), 'utf8');
  }

  function reviewTrashId() {
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  function reviewEnsureRoot() {
    fs.mkdirSync(path.resolve(REVIEW_DIR), { recursive: true });
  }

  function reviewIsTrash(rel) {
    const r = String(rel == null ? '' : rel).replace(/\\/g, '/');
    return r === '.回收站' || r.startsWith('.回收站/');
  }

  function resolveReviewPath(rel) {
    const root = path.resolve(REVIEW_DIR);
    const r = String(rel == null ? '' : rel).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const full = r ? path.resolve(root, r) : root;
    if (full !== root && !full.startsWith(root + path.sep)) return null;   // 越界 → null（不接受 .. 逃出）
    return { root: root, rel: r, full: full };
  }

  // 根目录是否存在（给面板显示"目录不见了"用）
  ipcMain.handle('review:root', () => {
    const root = path.resolve(REVIEW_DIR);
    let exists = false;
    try { exists = fs.statSync(root).isDirectory(); } catch (ex) { exists = false; }
    return { ok: exists, root: root, label: REVIEW_DIR, exists: exists };
  });

  // 列目录：目录在前、中文按拼音排；text 标记可预览的文本类（md/txt/json…）
  ipcMain.handle('review:files', (e, rel) => {
    const t = resolveReviewPath(rel);
    if (!t) return { ok: false, err: '越界路径：仅可浏览「自我复盘」目录' };
    let ents = [];
    try { ents = fs.readdirSync(t.full, { withFileTypes: true }); }
    catch (ex) { return { ok: false, err: '无法读取目录：' + t.full }; }
    const rows = ents
      .filter(en => !en.name.startsWith('.') && !en.name.startsWith('~$'))
      .map(en => {
        let isDir = en.isDirectory(), size = 0, mtime = 0;
        try {
          const st = fs.statSync(path.join(t.full, en.name));
          isDir = st.isDirectory(); size = isDir ? 0 : st.size; mtime = Math.floor(st.mtimeMs / 1000);
        } catch (ex2) { warnOnce("main", ex2) }
        return { name: en.name, isDir: isDir, size: size, mtime: mtime, text: isDir || REVIEW_TEXT_EXT.test(en.name) };
      })
      .sort((a, b) => (b.isDir - a.isDir) || a.name.localeCompare(b.name, 'zh'));
    return { ok: true, root: t.root, rel: t.rel, label: REVIEW_DIR, rows: rows };
  });

  // 读正文（utf8）：返回相对路径 / 绝对路径 / 大小 / 修改时间 / 内容 / 是否截断
  ipcMain.handle('review:read', (e, rel) => {
    const t = resolveReviewPath(rel);
    if (!t) return { ok: false, err: '越界路径：仅可读取「自我复盘」目录' };
    if (t.full === t.root) return { ok: false, err: '这是根目录，不是文档' };
    try {
      const st = fs.statSync(t.full);
      if (st.isDirectory()) return { ok: false, err: '这是目录，不是文档' };
      if (st.size > 512 * 1024 * 1024) return { ok: false, err: '文件过大（>512MB），不预览' };
      const buf = fs.readFileSync(t.full);
      const cut = buf.length > REVIEW_MAX_BYTES;
      return {
        ok: true, rel: t.rel, path: t.full, size: st.size, mtime: Math.floor(st.mtimeMs / 1000),
        content: buf.slice(0, REVIEW_MAX_BYTES).toString('utf8'), cut: cut, text: REVIEW_TEXT_EXT.test(t.full)
      };
    } catch (ex) { return { ok: false, err: '读取失败：' + String((ex && ex.message) || ex) }; }
  });

  // 新建文档 / 文件夹（只允许当前目录内一层名字；文件已存在就明确报错，不覆盖）
  ipcMain.handle('review:create', (e, args) => {
    const a = args || {};
    reviewEnsureRoot();
    const dir = resolveReviewPath(a.dir || '');
    if (!dir) return { ok: false, err: '越界路径：只能在「自我复盘」目录内新建' };
    try {
      if (!fs.statSync(dir.full).isDirectory()) return { ok: false, err: '目标不是文件夹' };
    } catch (ex) {
      return { ok: false, err: '目标文件夹不存在：' + dir.rel };
    }
    const kind = a.kind === 'dir' ? 'dir' : (a.kind === 'txt' ? 'txt' : 'md');
    const nm = reviewSafeName(a.name, kind);
    if (!nm.ok) return nm;
    const rel = dir.rel ? dir.rel + '/' + nm.name : nm.name;
    const t = resolveReviewPath(rel);
    if (!t) return { ok: false, err: '名字不合法' };
    if (fs.existsSync(t.full)) return { ok: false, err: '同名已存在：' + nm.name };
    try {
      if (kind === 'dir') {
        fs.mkdirSync(t.full);
      } else {
        const text = String(a.content == null ? '' : a.content);
        if (Buffer.byteLength(text, 'utf8') > REVIEW_MAX_BYTES) return { ok: false, err: '内容超过 4 MB，先精简再保存' };
        fs.mkdirSync(path.dirname(t.full), { recursive: true });
        fs.writeFileSync(t.full, text, { encoding: 'utf8', flag: 'wx' });
      }
      const st = fs.statSync(t.full);
      return { ok: true, rel: t.rel, name: nm.name, isDir: kind === 'dir', size: st.size, mtime: Math.floor(st.mtimeMs / 1000) };
    } catch (ex) { return { ok: false, err: '新建失败：' + String((ex && ex.message) || ex) }; }
  });

  // 写正文：只改已存在的文本文件（md / txt / json / csv / 代码等），不覆盖目录、不写符号链接
  ipcMain.handle('review:write', (e, args) => {
    const a = args || {};
    const t = resolveReviewPath(a.rel);
    if (!t || t.full === t.root) return { ok: false, err: '没有指定要写的文档' };
    if (reviewIsTrash(t.rel)) return { ok: false, err: '回收站里的文件不能直接编辑' };
    if (!REVIEW_TEXT_EXT.test(t.full)) return { ok: false, err: '这种格式不能在面板里编辑（只支持文本类）' };
    try {
      const st = fs.lstatSync(t.full);
      if (st.isSymbolicLink()) return { ok: false, err: '这是符号链接，不直接改写' };
      if (st.isDirectory()) return { ok: false, err: '这是目录，不是文档' };
      const text = String(a.content == null ? '' : a.content);
      if (Buffer.byteLength(text, 'utf8') > REVIEW_MAX_BYTES) return { ok: false, err: '内容超过 4 MB，先精简再保存' };
      fs.writeFileSync(t.full, text, 'utf8');
      const st2 = fs.statSync(t.full);
      return { ok: true, rel: t.rel, size: st2.size, mtime: Math.floor(st2.mtimeMs / 1000) };
    } catch (ex) { return { ok: false, err: '写入失败：' + String((ex && ex.message) || ex) }; }
  });

  // 重命名：只改同一层名字；目标已存在就报错，不静默覆盖
  ipcMain.handle('review:rename', (e, args) => {
    const a = args || {};
    const t = resolveReviewPath(a.rel);
    if (!t || t.full === t.root) return { ok: false, err: '没有指定要改名的文件' };
    if (reviewIsTrash(t.rel)) return { ok: false, err: '回收站里的文件不能直接改名' };
    try {
      const st = fs.lstatSync(t.full);
      if (st.isSymbolicLink()) return { ok: false, err: '这是符号链接，不直接改名' };
      const kind = st.isDirectory() ? 'dir' : 'file';
      const nm = reviewSafeName(a.name, kind);
      if (!nm.ok) return nm;
      if (kind === 'file' && !path.extname(nm.name)) {
        const oldExt = path.extname(t.full);
        if (oldExt) nm.name += oldExt;
      }
      const target = path.join(path.dirname(t.full), nm.name);
      if (target === t.full) return { ok: true, rel: t.rel, name: nm.name };
      if (fs.existsSync(target)) return { ok: false, err: '同名已存在：' + nm.name };
      fs.renameSync(t.full, target);
      const newRel = path.relative(t.root, target).replace(/\\/g, '/');
      return { ok: true, rel: newRel, name: nm.name, isDir: st.isDirectory() };
    } catch (ex) { return { ok: false, err: '改名失败：' + String((ex && ex.message) || ex) }; }
  });

  // 删除：不物理删，移动到「.回收站」并写清单；文件/文件夹都支持
  ipcMain.handle('review:delete', (e, args) => {
    const a = args || {};
    const t = resolveReviewPath(a.rel);
    if (!t || t.full === t.root) return { ok: false, err: '根目录不能删除' };
    if (reviewIsTrash(t.rel)) return { ok: false, err: '这里已经在回收站里了' };
    let st = null;
    try { st = fs.lstatSync(t.full); } catch (ex) { return { ok: false, err: '文件不存在：' + t.rel }; }
    if (st.isSymbolicLink()) return { ok: false, err: '这是符号链接，不移动' };
    const id = reviewTrashId();
    const trashPath = path.join(REVIEW_TRASH_DIR, id);
    const tr = reviewTrashRead();
    if (tr.err) return { ok: false, err: '回收站清单读不出，没删：' + tr.err };
    try {
      fs.mkdirSync(REVIEW_TRASH_DIR, { recursive: true });
      try { fs.renameSync(t.full, trashPath); }
      catch (ex) {
        // 同盘正常走 rename；万一跨盘（REVIEW_DIR 被配到别的盘）才退回复制+删除，并保留错误上下文
        if (ex && ex.code === 'EXDEV') { fs.cpSync(t.full, trashPath, { recursive: true }); fs.rmSync(t.full, { recursive: true, force: true }); }
        else throw ex;
      }
      tr.items.push({ id: id, rel: t.rel, name: path.basename(t.full), isDir: st.isDirectory(), at: Date.now() });
      try { reviewTrashWrite(tr.items); }
      catch (wex) {
        // 清单写不进就把文件放回原位：宁可这次删失败，也不留「回收站里有文件、清单没记录」的孤儿
        try { fs.renameSync(trashPath, t.full); }
        catch (rex) { return { ok: false, err: '文件已在回收站但清单写不进，且还原失败：' + String((wex && wex.message) || wex) + ' / ' + String((rex && rex.message) || rex) }; }
        return { ok: false, err: '回收站清单写不进，已还原文件：' + String((wex && wex.message) || wex) };
      }
      return { ok: true, id: id, rel: t.rel, name: path.basename(t.full) };
    } catch (ex) { return { ok: false, err: '删除失败：' + String((ex && ex.message) || ex) }; }
  });

  // 回收站列表：只列清单里还在的条目；清单损坏时明确报错，不假装空
  ipcMain.handle('review:trash', () => {
    const tr = reviewTrashRead();
    if (tr.err) return { ok: false, err: tr.err };
    const items = tr.items.filter((it) => it && it.id && fs.existsSync(path.join(REVIEW_TRASH_DIR, String(it.id))));
    if (items.length !== tr.items.length) reviewTrashWrite(items);
    return { ok: true, items: items };
  });

  // 从回收站恢复：目标已存在就拒绝，不做覆盖；原来的父目录不在就补出来
  ipcMain.handle('review:restore', (e, id) => {
    const tr = reviewTrashRead();
    if (tr.err) return { ok: false, err: tr.err };
    const it = tr.items.find((x) => x && String(x.id) === String(id));
    if (!it) return { ok: false, err: '回收站里没有这一条' };
    const target = resolveReviewPath(it.rel);
    if (!target || target.full === target.root) return { ok: false, err: '原路径不合法，不能恢复' };
    if (fs.existsSync(target.full)) return { ok: false, err: '原位置已有同名文件：' + it.rel };
    try {
      fs.mkdirSync(path.dirname(target.full), { recursive: true });
      fs.renameSync(path.join(REVIEW_TRASH_DIR, String(it.id)), target.full);
      reviewTrashWrite(tr.items.filter((x) => String(x.id) !== String(it.id)));
      return { ok: true, rel: it.rel };
    } catch (ex) { return { ok: false, err: '恢复失败：' + String((ex && ex.message) || ex) }; }
  });

  // 彻底删除单条（不可恢复；界面必须二次确认）
  ipcMain.handle('review:purge', (e, id) => {
    const tr = reviewTrashRead();
    if (tr.err) return { ok: false, err: tr.err };
    const it = tr.items.find((x) => x && String(x.id) === String(id));
    if (!it) return { ok: false, err: '回收站里没有这一条' };
    try {
      fs.rmSync(path.join(REVIEW_TRASH_DIR, String(it.id)), { recursive: true, force: true });
      reviewTrashWrite(tr.items.filter((x) => String(x.id) !== String(it.id)));
      return { ok: true };
    } catch (ex) { return { ok: false, err: '彻底删除失败：' + String((ex && ex.message) || ex) }; }
  });

  // 清空回收站（不可恢复；界面必须二次确认）
  ipcMain.handle('review:empty-trash', () => {
    const tr = reviewTrashRead();
    if (tr.err) return { ok: false, err: tr.err };
    try {
      tr.items.forEach((it) => {
        if (it && it.id) fs.rmSync(path.join(REVIEW_TRASH_DIR, String(it.id)), { recursive: true, force: true });
      });
      reviewTrashWrite([]);
      return { ok: true, count: tr.items.length };
    } catch (ex) { return { ok: false, err: '清空回收站失败：' + String((ex && ex.message) || ex) }; }
  });

  // ---- 自动复盘（2026-12-03）：状态条 / 手动跑一次 / 日志 / 最新一篇 ----
  // 用户不触发、不维护，平时只看；这里只把「开没开、上次什么时候、有没有失败」递给面板。
  const autoReview = ctx.autoReview || null;

  ipcMain.handle('review:auto-status', () => {
    if (!autoReview) return { ok: false, err: '自动复盘服务没起（主进程是旧版）' };
    try { return autoReview.status(); } catch (ex) { return { ok: false, err: String((ex && ex.message) || ex) }; }
  });

  ipcMain.handle('review:auto-run', () => {
    if (!autoReview) return { ok: false, err: '自动复盘服务没起（主进程是旧版）' };
    try { return autoReview.runNow(); } catch (ex) { return { ok: false, err: String((ex && ex.message) || ex) }; }
  });

  // 最新一篇复盘：面板没记住上次文件时自动打开它（用户不用自己翻库）
  ipcMain.handle('review:latest', () => {
    const root = path.join(path.resolve(REVIEW_DIR), '复盘');
    const found = [];
    (function walk(dir, rel) {
      let ents = [];
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (ex) { return; }
      for (const en of ents) {
        const r = rel ? rel + '/' + en.name : en.name;
        if (en.isDirectory()) { walk(path.join(dir, en.name), r); continue; }
        if (!/\.md$/i.test(en.name) || en.name.startsWith('_')) continue;   // _索引.md 是目录页，不算“最新一篇”
        try { found.push({ rel: '复盘/' + r, mtime: fs.statSync(path.join(dir, en.name)).mtimeMs }); } catch (ex2) { /* 单个文件读不到不影响其它 */ }
      }
    })(root, '');
    found.sort((a, b) => b.mtime - a.mtime);
    return found.length ? { ok: true, rel: found[0].rel, mtime: Math.floor(found[0].mtime / 1000) } : { ok: false, err: '还没有复盘' };
  });
};
