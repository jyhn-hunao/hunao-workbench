// ipc/skills.js —— 从 main.js 搬出（2026-12-01 · M2 · 批 14）
//
// 三件事：① 扫技能根目录列清单（skills:list）；② 在资源管理器里打开某个技能（skills:open）；
// ③ 技能进化的动作白名单 + 参数清洗 + 转发（skills:call，单一写入口是 工具\skill-evolution.mjs）。
//
// 技能根口径（2026-11-12 修过一次）：必须跟**引擎 home** = DSH_HOME（env 优先），
// 不能用「外壳同级\引擎\.dsh」——启动.vbs 用 DSH_CUSTOMER_HOME 把 home 指到 引擎数据\.dsh，
// 原来扫的是不存在的目录，面板恒 0 个。
//
// ⚠ __dirname 在这里是 外壳\ipc，不是 外壳 → 一律用 ctx.shellDir（= main.js 的 __dirname）。
// ⚠ 两段在 main.js 里原来相隔 700 行，合并成一个模块：require 只能一处，二次 require 会重复注册通道。

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const fs = ctx.fs;
  const path = ctx.path;
  const os = ctx.os;
  const shell = ctx.shell;
  const DSH_HOME = ctx.DSH_HOME;
  const shellDir = ctx.shellDir;
  const runToolAsync = ctx.runToolAsync;
  const warnOnce = ctx.warnOnce;
  const log = ctx.log;

  // ---- 技能（Skill）清单：扫描 DSH 技能根目录 ----
  // 约定来源 @deepseek-ai/dsh-skill-filesystem：
  //   用户级 <dshHome>/skills（本机 = <工作台>\引擎\.dsh\skills）
  //   项目级 <项目根>/.dsh/skills 与 <项目根>/.agents/skills
  //   自定义 settings.yaml 的 customSkillDirs
  // 技能格式（只在根目录顶层被发现）：<名字>/SKILL.md 目录包，或 <名字>.md 单文件；
  // SKILL.md 顶部 YAML frontmatter 必需 name + description，可选 whenToUse 等。
  // 2026-11-12 修（用户报「技能面板空」）：技能根必须跟**引擎 home**。
  //   原来用 DSH_DATA_DIR = <外壳同级>\引擎\.dsh，而启动.vbs 用 DSH_CUSTOMER_HOME 把 home 指到 引擎数据\.dsh
  //   ⇒ 扫的是不存在的目录，面板恒 0 个；DSH_HOME 已经是「env 优先」的那个值。
  const SKILLS_DIR = path.join(DSH_HOME, 'skills');

  // 极简 frontmatter 解析：只取 --- 块里的 name / description / whenToUse（其余字段忽略）
  function parseSkillFrontmatter(text) {
    const meta = {};
    const m = String(text || '').match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/);
    if (!m) return meta;
    for (const line of m[1].split(/\r?\n/)) {
      const kv = line.match(/^([A-Za-z][\w-]*)\s*:\s*(.*)$/);
      if (!kv) continue;
      const key = kv[1];
      let val = kv[2].trim();
      val = val.replace(/^["']|["']$/g, '').replace(/\s+#.*$/, '').trim();
      if (key === 'name' || key === 'description' || key === 'whenToUse') meta[key] = val;
    }
    return meta;
  }

  // 读取一个技能（目录包或单文件），返回目录条目
  function readSkill(file, dirPath, format) {
    const entry = {
      name: '', description: '', whenToUse: '',
      file: file, dir: dirPath, format: format, valid: false, error: ''
    };
    try {
      const text = fs.readFileSync(file, 'utf8');
      const meta = parseSkillFrontmatter(text);
      entry.name = meta.name || '';
      entry.description = meta.description || '';
      entry.whenToUse = meta.whenToUse || '';
      const st = fs.statSync(file);
      entry.mtime = st.mtimeMs;
      entry.size = st.size;
      if (!entry.name || !entry.description) {
        entry.error = 'frontmatter 缺少 name 或 description（引擎会丢弃该技能）';
      } else {
        entry.valid = true;
      }
    } catch (e) {
      entry.error = '读取失败：' + (e && e.message || e);
    }
    return entry;
  }

  ipcMain.handle('skills:list', () => {
    const out = { skillsDir: SKILLS_DIR, roots: [], skills: [] };
    // 扫描根：用户级 + 项目级（工作台所在目录）+ 自定义目录
    const roots = [
      { source: 'user-dsh', rank: 400, dir: SKILLS_DIR },
      { source: 'project-dsh', rank: 100, dir: path.join(shellDir, '.dsh', 'skills') },
      { source: 'project-agents', rank: 200, dir: path.join(shellDir, '.agents', 'skills') }
    ];
    for (const r of roots) {
      let exists = false;
      try { exists = fs.statSync(r.dir).isDirectory(); } catch (e) { exists = false; }
      out.roots.push({ source: r.source, rank: r.rank, dir: r.dir, exists: exists });
      if (!exists) continue;
      let names = [];
      try { names = fs.readdirSync(r.dir); } catch (e) { continue; }
      for (const n of names) {
        if (n === '.system' || n === '.git' || n.startsWith('_') || n.startsWith('.')) continue;   // 跳过系统/说明目录
        const full = path.join(r.dir, n);
        let st = null;
        try { st = fs.statSync(full); } catch (e) { continue; }
        if (st.isDirectory()) {
          const entryFile = path.join(full, 'SKILL.md');
          if (!fs.existsSync(entryFile)) continue;   // 目录包必须有 SKILL.md
          const entry = readSkill(entryFile, full, 'bundle');
          if (!entry.name) entry.name = n;
          entry.source = r.source;
          out.skills.push(entry);
        } else if (st.isFile() && /\.md$/i.test(n)) {
          const entry = readSkill(full, r.dir, 'flat');
          if (!entry.name) entry.name = n.replace(/\.md$/i, '');
          entry.source = r.source;
          out.skills.push(entry);
        }
      }
    }
    // 优先级高（rank 小）的排前面；同名去重，保留优先级高的
    out.skills.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    const seen = {};
    out.skills = out.skills.filter(s => {
      const key = String(s.name || '').toLowerCase();
      if (seen[key]) return false;
      seen[key] = true;
      return true;
    });
    return out;
  });

  // 打开技能目录 / 打开单个技能正文（系统默认程序）
  ipcMain.handle('skills:open', (e, target) => {
    const p = target ? String(target) : SKILLS_DIR;
    try { if (fs.existsSync(p)) { shell.openPath(p); return { ok: true, path: p }; } } catch (ex) { warnOnce("main", ex) }
    return { ok: false, err: '路径不存在：' + p };
  });

  // ==== 技能进化（2026-11-26）：技能管理 + 自进化，场景「记忆」的「技能进化台」抽屉用 ====
  // 单一写入口是 工具\skill-evolution.mjs（ledger/evals 全部加锁）；主进程只做动作白名单 + 参数清洗 + 转发，
  // 正文走临时文件（命令行不拼长文本），跑完删。⛔ 面板不能传任意命令，只能选这里的动作。
  const SKILL_EVO_TOOL = path.join(shellDir, '..', '工具', 'skill-evolution.mjs');
  const SKILL_EVO_TEXT_MAX = 200 * 1024;
  function skevoArg(v, n) { return String(v == null ? '' : v).replace(/[\r\n\t]/g, ' ').trim().slice(0, n) }
  function skevoWs(o) {
    const w = String((o && o.workspace) || '').trim();
    return (w && fs.existsSync(w)) ? ['--工作区', w.slice(0, 400)] : [];
  }
  function skevoTmp(text) {
    const f = path.join(os.tmpdir(), 'skevo-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8) + '.md');
    fs.writeFileSync(f, String(text || '').slice(0, SKILL_EVO_TEXT_MAX), 'utf8');
    return f;
  }
  ipcMain.handle('skills:call', async (e, action, opt) => {
    const o = (opt && typeof opt === 'object') ? opt : {};
    const ws = skevoWs(o);
    const key = skevoArg(o.key, 160);
    const id = skevoArg(o.id, 80);
    const name = skevoArg(o.name, 64);
    let args = null;
    let tmp = '';
    switch (String(action || '')) {
      case 'overview': args = ['概览', '--json', ...ws]; break;
      case 'list': args = ['列表', '--json', ...ws]; break;
      case 'get': if (!key) return { ok: false, err: '缺技能键' }; args = ['看', '--json', '--键', key, ...ws]; break;
      case 'create': {
        if (!name) return { ok: false, err: '缺技能名' };
        const desc = skevoArg(o.description, 300);
        const content = String(o.content || '');
        if (content) tmp = skevoTmp(content);
        args = ['建', '--名', name, '--根', skevoArg(o.root, 20) || 'user-dsh', '--描述', desc, ...(tmp ? ['--正文', '@' + tmp] : []), ...ws];
        break;
      }
      case 'save': {
        if (!key) return { ok: false, err: '缺技能键' };
        const content = String(o.content || '');
        if (!content) return { ok: false, err: '正文是空的' };
        tmp = skevoTmp(content);
        args = ['存', '--键', key, '--预期hash', skevoArg(o.hash, 80), '--正文', '@' + tmp, ...ws];
        break;
      }
      case 'invoke': {
        if (!key) return { ok: false, err: '缺技能键' };
        args = ['用', '--键', key, '--预期hash', skevoArg(o.hash, 80)];
        if (o.model !== undefined) args.push('--模型', o.model ? 'on' : 'off');
        if (o.user !== undefined) args.push('--用户', o.user ? 'on' : 'off');
        args.push(...ws);
        break;
      }
      case 'remove': if (!key) return { ok: false, err: '缺技能键' }; args = ['删', '--键', key, '--预期hash', skevoArg(o.hash, 80), ...ws]; break;
      case 'versions': if (!key) return { ok: false, err: '缺技能键' }; args = ['版本', '--键', key, ...ws]; break;
      case 'versionContent': if (!key || !id) return { ok: false, err: '缺技能键或版本' }; args = ['版本', '看', '--键', key, '--版本', id, '--json', ...ws]; break;
      case 'versionRestore': if (!key || !id) return { ok: false, err: '缺技能键或版本' }; args = ['版本', '恢复', '--键', key, '--版本', id, '--预期hash', skevoArg(o.hash, 80), ...ws]; break;
      case 'trash': {
        const act = skevoArg(o.action, 10);
        args = act === '清空' ? ['回收站清空', ...(id ? ['--id', id] : [])] : ['回收站', '--json'];
        break;
      }
      case 'trashRestore': if (!id) return { ok: false, err: '缺回收站 id' }; args = ['回收站恢复', '--id', id, ...ws]; break;
      case 'suggestions': args = ['建议', '--json', ...(skevoArg(o.status, 20) ? ['--状态', skevoArg(o.status, 20)] : [])]; break;
      case 'suggestion': if (!id) return { ok: false, err: '缺建议 id' }; args = ['建议', '看', '--id', id, '--json']; break;
      case 'suggestionAct': {
        if (!id) return { ok: false, err: '缺建议 id' };
        const act = skevoArg(o.act, 10);
        if (act === '弃' || act === '删') args = ['建议', act, '--id', id];
        else args = ['建议', '标', '--id', id, '--状态', skevoArg(o.status, 20)];
        break;
      }
      case 'trajectories': args = ['轨迹', '--json']; break;
      case 'trajectory': if (!id) return { ok: false, err: '缺轨迹 id' }; args = ['轨迹看', '--id', id]; break;
      case 'collect': args = ['轨迹', '收', '--json']; break;
      case 'drafts': args = ['草稿', '--json']; break;
      case 'draft': if (!id) return { ok: false, err: '缺草稿 id' }; args = ['草稿', '--id', id, '--json']; break;
      case 'draftAct': {
        if (!id) return { ok: false, err: '缺草稿 id' };
        if (skevoArg(o.act, 10) === '弃') { args = ['草稿', '弃', '--id', id]; break; }
        const content = String(o.content || '');
        if (!content) return { ok: false, err: '正文是空的' };
        tmp = skevoTmp(content);
        args = ['草稿', '改', '--id', id, '--正文', '@' + tmp];
        break;
      }
      case 'adopt': if (!id) return { ok: false, err: '缺草稿 id' }; args = ['采纳', '--草稿', id, ...ws]; break;
      case 'cases': args = ['用例', '--json', ...(skevoArg(o.skillName, 64) ? ['--技能', skevoArg(o.skillName, 64)] : [])]; break;
      case 'runs': args = ['回测', '--json', ...(skevoArg(o.skillName, 64) ? ['--技能', skevoArg(o.skillName, 64)] : []), ...(id ? ['--id', id] : [])]; break;
      case 'todo': {
        args = ['待办', '--场景', skevoArg(o.scene, 40) || '记忆'];
        const kind = skevoArg(o.kind, 10);
        if (kind) args.push('--类型', kind);
        if (id) args.push('--id', id);
        if (o.skillName) args.push('--技能', skevoArg(o.skillName, 64));
        break;
      }
      case 'check': args = ['自检', ...ws]; break;
      case 'pluginStatus': args = ['状态', '--json']; break;
      case 'pluginInstall': args = ['安装']; break;
      case 'pluginUninstall': args = ['卸载']; break;
      case 'pluginSettings': {
        args = ['设置'];
        if (o.enabled !== undefined) args.push('--开关', o.enabled ? 'on' : 'off');
        if (o.threshold !== undefined) args.push('--阈值', String(Number(o.threshold) || 5));
        if (o.maxSteps !== undefined) args.push('--步数', String(Number(o.maxSteps) || 40));
        if (o.keepDays !== undefined) args.push('--保留', String(Number(o.keepDays) || 14));
        break;
      }
      case 'open': {
        // 只在主进程开文件：面板给技能键，主进程按列表找到路径再打开，不接受任意路径
        const r0 = await runToolAsync(SKILL_EVO_TOOL, ['看', '--键', key, '--json', ...ws], 20000);
        if (!r0.ok) return r0;
        let d = null; try { d = JSON.parse(r0.out); } catch { d = null; }
        if (!d || !d.skill || !d.skill.path) return { ok: false, err: '读不到技能路径' };
        const err = shell.openPath(String(d.skill.path));
        return err ? { ok: false, err: err } : { ok: true };
      }
      default: return { ok: false, err: '不认识的技能进化动作：' + action };
    }
    const r = await runToolAsync(SKILL_EVO_TOOL, args, 30000);
    if (tmp) { try { fs.unlinkSync(tmp) } catch (e) { warnOnce('skills', e) } }
    if (!r.ok) return r;
    let data = null;
    try { data = JSON.parse(r.out); } catch (ex) {
      const tail = String(r.err || r.out || '').split(/\r?\n/).filter(Boolean).slice(-3).join(' / ');
      return { ok: false, err: '技能进化脚本输出不是 JSON' + (tail ? '：' + tail : '（退出码 ' + r.code + '）') };
    }
    if (data && data.ok === false && r.code !== 0) { data.err = data.err || r.err; return data; }
    return data;
  });
};