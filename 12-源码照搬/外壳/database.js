// database.js —— 本仓唯一的数据写入入口（V1 迭代 M2 · 解耦第一刀 · 2026-11-27）
//
// 为什么要有它：全仓 236 处裸 `JSON.parse`、7 处「用正则改 JSON / markdown」，三类事故全是静默的：
//   ① 改完 JSON 不合法；② 改到了不该动的字段（切项目把 sessionId 动了一个字节，人格与工位卡当场失效）；
//   ③ 写到一半断电，留下半截文件。
//   这里把「校验 / 原子写 / 备份 / 改前自证」收成一处，其它模块只许调它。
//
// 纪律（2026-11-27 起，写进 AGENTS.md）：
//   ⛔ 模块里不许再 `fs.writeFileSync('*.json', ...)` 直写配置；
//   ⛔ 不许在调用点自己拼好 `.replace()` 就直接落盘 —— 正则只许出现在「算新文本」的纯函数里，
//      落盘一律走 `db.write(file, newText, { 允许动哪些字段 })`。
//
// 能力：
//   readJson(file)                      读 + 解析（文件不在返回 null；解析失败抛出带文件名）
//   check(file, newText, opts)          只校验不写：结构自证（改前那些「写前自证」统一收在这里）
//   write(file, newText, opts)          校验 → 备份 → 原子写（能 rename 就走 tmp+rename）
//   writeChecked(file, newText, opts)   write 的别名，给迁移期的旧代码用，语义更直白
//
// 自证 opts（三选一，可叠加）：
//   allowFields: ['pinTarget', 'repo']  两边 `JSON.parse` 后删掉这些字段名，其余必须语义等价
//   allowPaths: ['ports.dsh', 'tasks.0.time']
//                                       按点号路径放行（支持数组下标）：只删这些叶子，
//                                       其余（含同名字段在别处的值）必须语义等价。
//                                       设置面板改单个键走这个，别用 allowFields 图省事——
//                                       同名键在别的子树里被改动就检不出来了（2026-12-01）。
//   maxChangedLines: 1                  markdown：按行比，变了的行数不许超过 n
//                                       （按 \r?\n 切，所以行尾 CRLF/LF 的差异不算改动）
//   json: true                          只想确认「改写后仍是合法 JSON」，不比对内容
//
// 备份：`<file>.bak`（固定一名，只留一份）。为什么不按时间戳留多份：
//   `scenarios\` 目录下的 `.bak` 会被场景/文件面板扫到，攒多了就是垃圾。
//
// 零依赖：只用注入的 fsx，不 require 任何东西 —— 这样自检可以用内存实现，不必碰真磁盘。

'use strict';

// 稳定序列化：对象键排序后比较。JSON.parse 出来的键序由文本决定，
// 改动一处后键序可能变，但语义没变 —— 用 stringify 直比会误报。
function stable(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  const keys = Object.keys(v).sort();
  return '{' + keys.map(function (k) { return JSON.stringify(k) + ':' + stable(v[k]); }).join(',') + '}';
}

// 深拷贝并删掉指定字段名（递归，任意层级同名都删）
function stripFields(v, names) {
  if (!names || !names.length) return v;
  if (Array.isArray(v)) return v.map(function (x) { return stripFields(x, names); });
  if (v === null || typeof v !== 'object') return v;
  const out = {};
  for (const k of Object.keys(v)) {
    if (names.indexOf(k) >= 0) continue;
    out[k] = stripFields(v[k], names);
  }
  return out;
}

// 深拷贝并删掉指定路径的叶子（支持数组下标）：
//   ['ports.dsh']            → 只删 ports.dsh
//   ['tasks.0.time']         → 只删 tasks[0].time，tasks[1] 原样
//   ['tasks']                → 整个 tasks（新增/删除任务这种整体变更用它）
// 2026-12-01：删空的父对象要一起收掉。原来只删叶子，留下 { ports: {} }，
// 和原来的 {} 比「不等价」—— 往老文件里新加一个路径（如 ports.wechat）反而被判「结构被改」。
// 两边都剪空对象，就等于只比真实内容。
function pruneEmptyObjects(v) {
  if (Array.isArray(v)) return v.map(pruneEmptyObjects);
  if (v === null || typeof v !== 'object') return v;
  const out = {};
  for (const k of Object.keys(v)) {
    const x = pruneEmptyObjects(v[k]);
    if (x !== null && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).length === 0) continue;
    out[k] = x;
  }
  return out;
}

function stripPaths(v, paths) {
  if (!paths || !paths.length) return v;
  if (v === null || typeof v !== 'object') return v;
  // 本层：整键放行的进 exact，还要往下走的进 sub
  const exact = new Set();
  const sub = new Map();
  for (const p of paths) {
    const s = String(p);
    const i = s.indexOf('.');
    if (i < 0) { exact.add(s); continue; }
    const head = s.slice(0, i);
    if (!sub.has(head)) sub.set(head, []);
    sub.get(head).push(s.slice(i + 1));
  }
  if (Array.isArray(v)) {
    return pruneEmptyObjects(v.map(function (x, idx) {
      const k = String(idx);
      if (exact.has(k)) return x;
      return sub.has(k) ? stripPaths(x, sub.get(k)) : x;
    }));
  }
  const out = {};
  for (const k of Object.keys(v)) {
    if (exact.has(k)) continue;
    out[k] = sub.has(k) ? stripPaths(v[k], sub.get(k)) : v[k];
  }
  return pruneEmptyObjects(out);
}

function createDatabase(opts) {
  opts = opts || {};
  const fsx = opts.fsx;
  if (!fsx || typeof fsx.readText !== 'function' || typeof fsx.writeText !== 'function') {
    throw new Error('createDatabase 需要 fsx（至少 readText / writeText / exists）');
  }
  const rename = typeof fsx.rename === 'function' ? fsx.rename : null;
  const unlink = typeof fsx.unlink === 'function' ? fsx.unlink : null;
  const onWarn = typeof opts.onWarn === 'function' ? opts.onWarn : function () { };
  const keepBackup = opts.keepBackup !== false;

  // 1) 读 + 解析：读不到给 null（调用方自己决定「没有」算什么），格式坏则抛
  function readJson(file) {
    const t = fsx.readText(file);
    if (t == null) return null;
    try { return JSON.parse(t); }
    catch (e) { throw new Error('JSON 解析失败：' + file + ' · ' + ((e && e.message) || e)); }
  }

  // 2) 只校验不写：三种自证都收在这里，调用点不用各写一套
  function check(file, newText, o) {
    o = o || {};
    if (typeof newText !== 'string') return { ok: false, err: '新内容不是字符串' };
    if (o.requireNonEmpty !== false && !newText.trim()) {
      return { ok: false, err: '新内容为空（拒绝写入，防误删整个文件）' };
    }
    const old = fsx.readText(file);
    if (old == null) return { ok: true, fresh: true };          // 新建：没有旧内容可自证
    // 乐观锁（2026-12-01）：调用方读到的必须还是盘上这一版。
    // 读-改-写之间别人改过（另一个面板 / 环境适配脚本），宁可拒写，也别拿旧值把人家的改动盖回去。
    if (typeof o.baseText === 'string' && old !== o.baseText) {
      return { ok: false, err: '文件在保存期间被改过（可能刚有别的面板或脚本写过），没敢覆盖：' + file };
    }

    // JSON 结构自证
    if (o.allowFields || o.allowPaths || o.json) {
      let a, b;
      try { a = JSON.parse(old); }
      catch (e) { return { ok: false, err: '旧文件不是合法 JSON：' + file + ' · ' + ((e && e.message) || e) }; }
      try { b = JSON.parse(newText); }
      catch (e) { return { ok: false, err: '改写后 JSON 不合法（未写入）：' + ((e && e.message) || e) }; }
      const fields = o.allowFields || [];
      const paths = o.allowPaths || [];
      let sa = a, sb = b;
      if (fields.length) { sa = stripFields(sa, fields); sb = stripFields(sb, fields); }
      if (paths.length) { sa = stripPaths(sa, paths); sb = stripPaths(sb, paths); }
      if (stable(sa) !== stable(sb)) {
        const allow = fields.concat(paths);
        return {
          ok: false,
          err: '自证失败：除「' + (allow.join(' / ') || '（未声明可动字段）') + '」之外的结构被改了（未写入）'
        };
      }
    }

    // markdown 行级自证
    if (typeof o.maxChangedLines === 'number') {
      const la = old.split(/\r?\n/);
      const lb = newText.split(/\r?\n/);
      let diff = Math.abs(la.length - lb.length);
      const n = Math.min(la.length, lb.length);
      for (let i = 0; i < n; i++) if (la[i] !== lb[i]) diff++;
      if (diff > o.maxChangedLines) {
        return { ok: false, err: '自证失败：改了 ' + diff + ' 行，上限 ' + o.maxChangedLines + ' 行（未写入）' };
      }
    }
    return { ok: true };
  }

  // 3) 写：校验 → 备份 → 原子写
  function write(file, newText, o) {
    const c = check(file, newText, o);
    if (!c.ok) return c;

    const old = fsx.readText(file);
    if (old != null && keepBackup) {
      try { fsx.writeText(file + '.bak', old); }
      catch (e) { onWarn('备份失败（继续写）：' + file + ' · ' + ((e && e.message) || e)); }
    }

    if (rename && unlink) {
      const tmp = file + '.tmp-write';
      try {
        fsx.writeText(tmp, newText);
        try { unlink(file); } catch (e) { /* 目标本来不在：正常 */ }
        rename(tmp, file);
        return { ok: true, atomic: true, backup: old != null && keepBackup ? file + '.bak' : '' };
      } catch (e) {
        try { unlink(tmp); } catch (e2) { /* tmp 没留下就算了 */ }
        return { ok: false, err: '原子写失败（原文件已备份）：' + ((e && e.message) || e) };
      }
    }

    // 没有 rename 能力（例如自检的内存 fsx）⇒ 退化为直写，但要说出来，不许静默
    fsx.writeText(file, newText);
    onWarn('非原子写（fsx 未提供 rename）：' + file);
    return { ok: true, atomic: false };
  }

  return { readJson: readJson, check: check, write: write, writeChecked: write };
}

// 4) 崩溃恢复（2026-12-02 · P2-1 扩展）：处理 write() 可能留下的两种残骸。
//    write() 的顺序是「写 .tmp-write → unlink 目标 → rename」。unlink 之后、rename 之前崩掉，目标就没了。
//      · 目标不在 + .tmp-write 在 → tmp 是写完的新内容（writeText 成功才会往下走），rename 恢复它
//      · 目标在   + .tmp-write 在 → 写已经落地，tmp 是垃圾，删掉
//      · 目标不在 + 只有 .bak     → 用 bak 复制回去（不恢复就是数据没了），bak 自己留着
//      · 目标在   + .bak 在       → 不碰：bak 是唯一历史
//    只扫一层、不递归：这些文件都平铺在 storages / data / scenarios 里。
//    用 fsx 而不是 require('fs')：本文件零依赖，自检能用内存 fs 跑。
function recoverDir(fsx, dir, onLog) {
  const out = { restored: [], dropped: [], failed: [] };
  const log = typeof onLog === 'function' ? onLog : function () { };
  const names = (fsx && typeof fsx.readDir === 'function' ? fsx.readDir(dir) : null);
  if (!names || !names.length) return out;
  const join = function (d, n) { return String(d).replace(/[\\/]+$/, '') + '/' + n; };

  // 1. .tmp-write 先处理：它比 .bak 新
  const TMP = '.tmp-write';
  for (const name of names) {
    const s = String(name || '');
    if (s.length <= TMP.length || s.indexOf(TMP) !== s.length - TMP.length) continue;
    const tmp = join(dir, s);
    const base = s.slice(0, s.length - TMP.length);
    const target = join(dir, base);
    try {
      if (fsx.exists(target)) {
        fsx.unlink(tmp);
        out.dropped.push(s);
      } else {
        fsx.rename(tmp, target);
        out.restored.push(s + ' → ' + base);
        log('[db] 从 .tmp-write 恢复：' + target);
      }
    } catch (e) {
      out.failed.push(s + '：' + ((e && e.message) || e));
    }
  }

  // 2. .bak：只补「目标整个不见了」的那种
  const BAK = '.bak';
  for (const name of names) {
    const s = String(name || '');
    if (s.length <= BAK.length || s.indexOf(BAK) !== s.length - BAK.length) continue;
    const bak = join(dir, s);
    const base = s.slice(0, s.length - BAK.length);
    const target = join(dir, base);
    try {
      if (fsx.exists(target)) continue;
      const old = fsx.readText(bak);
      if (old == null) { out.failed.push(s + '：读不出内容'); continue; }
      fsx.writeText(target, old);
      out.restored.push(s + ' → ' + base);
      log('[db] 从 .bak 兜底恢复：' + target);
    } catch (e) {
      out.failed.push(s + '：' + ((e && e.message) || e));
    }
  }
  return out;
}

// 5) 启动期入口：对一组目录逐个跑 recoverDir。
//    一个目录出错不连累别的（每个单独 catch，交给 onWarn 记一次），返回每目录的结果。
function recoverDirs(fsx, dirs, onLog, onWarn) {
  const warn = typeof onWarn === 'function' ? onWarn : function () { };
  return (Array.isArray(dirs) ? dirs : []).map(function (dir) {
    try {
      const rc = recoverDir(fsx, dir, onLog);
      if (rc.restored.length) onLog && onLog('[db] 崩溃恢复（' + dir + '）：' + rc.restored.join(' · '));
      if (rc.dropped.length) onLog && onLog('[db] 清掉已完成写入的 .tmp-write：' + rc.dropped.length + ' 个');
      if (rc.failed.length) warn('db', new Error('崩溃恢复失败：' + rc.failed.join(' · ')));
      return rc;
    } catch (e) {
      warn('db', e);
      return null;
    }
  });
}

module.exports = { createDatabase: createDatabase, stable: stable, stripFields: stripFields, stripPaths: stripPaths, recoverDir: recoverDir, recoverDirs: recoverDirs };
