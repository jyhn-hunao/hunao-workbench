// feature-console-data.js —— 功能台的分组与手写登记表（2026-12-07 从 feature-console.js 拆出）
//
// 纯数据，无依赖：GROUPS = 面板分组；BASE_FEATURES = 手写功能登记（一条 = 一个脚本 + 它能干的几件事）。
// 新脚本不想手写，在头部加一行 `// @功能台 {...}` 仍走自动登记（逻辑在 feature-console.js 的 2a 段）。

const GROUPS = [
  { id: 'switch', title: '插件开关', plain: '省 token / 守卫 / 记忆回响：装没装、什么模式、一条命令切（改完重启整壳生效）' },
  { id: 'memory', title: '记忆维护', plain: '近期记忆 / 人格记忆 / 通道记忆 / 场景记忆体检与收工 —— 原来全在命令行' },
  { id: 'data', title: '数据与迁移', plain: '个性化包：换机器搬人格 / 桌宠身体 / 记忆 / 技能 / 表情包（项目记忆不搬）；安装包与记忆包各管一段' },
  { id: 'auto', title: '自动维护', plain: '自动换会话 / 整理 / 巡检 / 清缓存 / staging / 回滚 / 日记 / 周记 / 刷内容 / 复盘 / B站同步 / 引擎检查 / 面板落盘 / 通道记忆 / 会话自愈 / 桌宠上游：开关、阈值、上次与下次' },
  { id: 'guard', title: '自检与发布', plain: '发布前红线、各层自检、引擎升级后接线核对（只读，跑完看输出）' },
  { id: 'pet', title: '桌宠', plain: '桌面身体、形象 / 动作素材上游更新（只读，跑完看输出）' },
  { id: 'flow', title: '协作与通道', plain: '人格引用同步、跨场景发消息、会话改名' },
  { id: 'window', title: '界面与窗口', plain: '主窗口上贴的原生浏览器侧栏：查文档 / 看页面（独立会话，不占场景面板）' },
  { id: 'project', title: '项目', plain: '接入新目录 / 改名 / 取消登记：项目只是定位，不动会话（切目录也能直接在对话窗口里点）' },
];

// 2. 功能登记：一条 = 一个脚本 + 它能干的几件事（args 是纯函数，只吃白名单输入）
//    —— 这张是「手写层」：按钮名 / 危险等级 / 参数能给准的才写这儿；
//       新脚本不想手写，在头部加一行 `// @功能台 {...}` 就会自动进目录（见 2a）。
const BASE_FEATURES = [
  // ── 界面与窗口 ───────────────────────────────────────────────────────
  {
    id: 'browser-sidebar', group: 'window', name: '浏览器侧栏',
    plain: '主窗口上贴一个原生浏览器（独立持久会话，查文档 / 看页面用；不占场景面板、不动引擎登录态）。',
    why: '官方能力搬迁时渲染层面板没做：只有 IPC 和命令文件，界面上一直没有入口（2026-12-03 补）。',
    script: '外壳\\scripts\\browser-sidebar.mjs',
    statusArgs: ['--status'],
    actions: [
      { id: 'state', label: '看状态', args: () => ['--status'] },
      { id: 'open', label: '打开（默认页）', danger: 'write', args: () => ['open'] },
      {
        id: 'open-url', label: '打开指定网址', danger: 'write',
        inputs: [{ key: 'url', label: '网址', kind: 'text', required: true, hint: 'https://…；同窗口内打开，不弹新窗' }],
        args: (v) => ['open', '--url', String(v.url || '')],
      },
      { id: 'right', label: '贴到右侧', danger: 'write', args: () => ['right'] },
      { id: 'back', label: '后退', args: () => ['back'] },
      { id: 'forward', label: '前进', args: () => ['forward'] },
      { id: 'close', label: '收起', danger: 'write', args: () => ['close'] },
    ],
  },
  {
    id: 'webai-ask', group: 'window', name: '网页版 AI', timeout: 240000,
    plain: '把问题派给顶栏那 5 个免费网页版（DeepSeek / 豆包 / 通义 / 智谱 / Kimi），借它们已登录的窗口回答；只在本机排队，不碰引擎。',
    why: '主进程桥和渲染层通道都在，但注释里的 scripts\\webai.mjs 一直不存在，界面上没有入口（2026-12-03 补）。',
    script: '外壳\\scripts\\webai.mjs',
    actions: [
      { id: 'keys', label: '看可用网页版', args: () => ['keys'] },
      { id: 'who', label: '看派给哪个窗口', args: () => ['who'] },
      { id: 'state', label: '看排队', args: () => ['state'] },
      {
        id: 'ask', label: '问一个', danger: 'write',
        inputs: [
          {
            key: 'key', label: '问哪个', kind: 'select', def: 'deepseek',
            options: [
              { v: 'deepseek', t: 'DeepSeek' }, { v: 'doubao', t: '豆包' }, { v: 'tongyi', t: '通义千问' },
              { v: 'chatglm', t: '智谱清言' }, { v: 'kimi', t: 'Kimi' },
            ],
            hint: '要先在顶栏打开过对应网页版并登录',
          },
          { key: 'text', label: '问题', kind: 'text', required: true, wide: true, hint: '会原样打进那个网页版的输入框' },
          { key: 'timeout', label: '最多等（秒）', kind: 'number', def: '180', hint: '5–600；网页版没回完就到点退出' },
        ],
        args: (v) => ['ask', String(v.key || 'deepseek'), String(v.text || ''), '--timeout', String((Number(v.timeout) || 180) * 1000)],
      },
    ],
  },
  // ── 项目 ─────────────────────────────────────────────────────────────
  {
    id: 'add-project', group: 'project', name: '接入项目',
    plain: '把一个新目录登记成项目：建项目记忆骨架 + 写 项目.json + 把面板 pinTarget 指过去（不建会话、不动当前会话）。',
    why: '「项目 ▾」按钮已下线（切目录改走对话窗口自己的目录选择），接项目的入口收进这里。',
    script: '外壳\\scripts\\attach-project.mjs',
    actions: [
      {
        id: 'dry', label: '先看会改什么',
        inputs: [{ key: 'root', label: '项目根目录', kind: 'text', required: true, hint: '例：D:\\codeData\\workData\\workCode\\mlw' }],
        args: (v) => ['--root', String(v.root || ''), '--dry'],
      },
      {
        id: 'go', label: '接入', danger: 'write',
        inputs: [{ key: 'root', label: '项目根目录', kind: 'text', required: true, hint: '同一路径；这条会真的写盘' }],
        args: (v) => ['--root', String(v.root || '')],
      },
    ],
  },
  {
    id: 'project-admin', group: 'project', name: '项目登记管理',
    plain: '改名 / 补别名 / 取消登记：只动登记与场景定位，不碰磁盘目录、不碰会话；取消登记后重接一次就能恢复。',
    why: '「项目 ▾」下线后这几个动作没有界面入口（2026-12-01 补回功能台）。',
    script: '外壳\\scripts\\project-manage.mjs',
    statusArgs: ['列'],
    actions: [
      { id: 'list', label: '列项目', args: () => ['列'] },
      {
        id: 'rename', label: '改名 / 别名', danger: 'write',
        inputs: [
          { key: 'from', label: '原项目名（或别名）', kind: 'text', required: true, hint: '先点「列项目」看现有名字' },
          { key: 'to', label: '新名字', kind: 'text', required: true, hint: '带 \\ / : * ? " < > | 会被拒' },
          { key: 'aliases', label: '别名', kind: 'text', hint: '逗号分隔，可留空；自动去重、去掉和新名字相同的' },
        ],
        args: (v) => ['改名', '--从', String(v.from || ''), '--到', String(v.to || ''), '--别名', String(v.aliases || '')],
      },
      {
        id: 'unreg-preview', label: '取消前先看',
        inputs: [{ key: 'name', label: '项目名（或别名）', kind: 'text', required: true }],
        args: (v) => ['取消', '--名', String(v.name || '')],
      },
      {
        id: 'unregister', label: '取消登记', danger: 'destructive',
        inputs: [{ key: 'name', label: '项目名（或别名）', kind: 'text', required: true, hint: '只删登记；磁盘目录与项目记忆都保留' }],
        args: (v) => ['取消', '--名', String(v.name || ''), '--yes'],
      },
    ],
  },
  // ── 插件开关 ─────────────────────────────────────────────────────────
  {
    id: 'token-switch', group: 'switch', name: '省 token 开关',
    plain: '把引擎自带的历史摘要 / 工具返回截断按需打开，长会话不再一路涨到几十万上下文。',
    why: '原来要手改 profile 的 YAML（缩进错一位引擎就起不来），所以只留了命令行。',
    script: '工具\\token-save-switch.mjs', restart: true, statusArgs: ['--status'],
    actions: [
      { id: 'status', label: '看状态', args: () => ['--status'] },
      {
        id: 'on', label: '打开', danger: 'write',
        inputs: [
          { key: 'threshold', label: '阈值', kind: 'number', def: '0.5', hint: '占上下文多少就摘要，0.5 = 一半' },
          { key: 'retain', label: '摘要后留', kind: 'number', def: '0.12', hint: '保留比例，0.12 = 12%' },
        ],
        args: (v) => ['--on', '--threshold', v.threshold || '0.5', '--retain', v.retain || '0.12'],
      },
      { id: 'off', label: '关掉', danger: 'write', args: () => ['--off'] },
    ],
  },
  {
    id: 'token-guard', group: 'switch', name: '省 token 守卫（插件）',
    plain: '把 插件\\省token守卫 作为 bundle 组进 web profile；shadow 只记日志，enforce 真拦。',
    why: '走 bundle 才是官方「新增插件」通道，手写 patch 新增 id 会被引擎拒掉。',
    script: '工具\\guard-switch.mjs', restart: true, statusArgs: ['--status'],
    actions: [
      { id: 'status', label: '看状态', args: () => ['--status'] },
      {
        id: 'on', label: '装上', danger: 'write',
        inputs: [{
          key: 'mode', label: '模式', kind: 'select', def: 'shadow',
          options: [{ v: 'shadow', t: 'shadow（只记不拦）' }, { v: 'enforce', t: 'enforce（真拦）' }],
        }],
        args: (v) => ['--on', '--mode', v.mode === 'enforce' ? 'enforce' : 'shadow'],
      },
      { id: 'off', label: '摘掉', danger: 'write', args: () => ['--off'] },
    ],
  },
  {
    id: 'mem-recall', group: 'switch', name: '记忆回响（每轮注入）',
    plain: '让引擎每轮把场景记忆的 §〇 / 近期 / 命中条目注入进上下文，不再靠会话自己想起来。',
    why: '插件在引擎启动时加载，装完 / 改模式必须重启整壳（⛔ 不要只重启引擎，token 会失效）。',
    script: '工具\\memory-echo.mjs', restart: true, statusArgs: ['--check'],
    actions: [
      { id: 'check', label: '查一遍', args: () => ['--check'] },
      { id: 'apply', label: '装上', danger: 'write', args: () => ['--apply'] },
      {
        id: 'mode', label: '改模式', danger: 'write',
        inputs: [{
          key: 'mode', label: '模式', kind: 'select', def: 'shadow',
          options: [{ v: 'shadow', t: 'shadow（只记日志）' }, { v: 'enforce', t: 'enforce（真注入）' }],
        }],
        args: (v) => ['--mode', v.mode === 'enforce' ? 'enforce' : 'shadow'],
      },
      { id: 'off', label: '摘掉', danger: 'write', args: () => ['--off'] },
    ],
  },
  {
    id: 'chat-archive', group: 'switch', name: '聊天档案（插件）',
    plain: '把 dsh-chat-archive 装进 web profile：按需查历史原文与单聊天记忆，往来原话落 引擎数据\\.dsh\\社交档案\\chat-archive.db。',
    why: '插件走 patch 才生效，手改 YAML 缩进错一位引擎就起不来；装完 / 改模式必须重启整壳。',
    script: '工具\\chat-archive.mjs', restart: true, statusArgs: ['--check'],
    actions: [
      { id: 'check', label: '看状态', args: () => ['--check'] },
      { id: 'apply', label: '装上', danger: 'write', args: () => ['--apply'] },
      {
        id: 'mode', label: '改模式', danger: 'write',
        inputs: [{
          key: 'mode', label: '模式', kind: 'select', def: 'enforce',
          options: [{ v: 'shadow', t: 'shadow（只看不查）' }, { v: 'enforce', t: 'enforce（真查真记）' }],
        }],
        args: (v) => ['--mode', v.mode === 'shadow' ? 'shadow' : 'enforce'],
      },
      { id: 'off', label: '摘掉', danger: 'write', args: () => ['--off'] },
    ],
  },
  {
    id: 'social-policy', group: 'switch', name: '社交策略（插件）',
    plain: '把 dsh-social-policy 装进 web profile：给已登记的社交会话每轮注入一张回复卡（表情 / 边界 / 频率）。',
    why: '回复风格写在 外壳\\data\\社交回复.json，但「让她照着说」要靠插件在引擎侧注入；装完必须重启整壳。',
    script: '工具\\social-strategy.mjs', restart: true, statusArgs: ['--check'],
    actions: [
      { id: 'check', label: '看状态', args: () => ['--check'] },
      { id: 'apply', label: '装上', danger: 'write', args: () => ['--apply'] },
      {
        id: 'mode', label: '改模式', danger: 'write',
        inputs: [{
          key: 'mode', label: '模式', kind: 'select', def: 'enforce',
          options: [{ v: 'shadow', t: 'shadow（只记不注入）' }, { v: 'enforce', t: 'enforce（真注入）' }],
        }],
        args: (v) => ['--mode', v.mode === 'shadow' ? 'shadow' : 'enforce'],
      },
      { id: 'off', label: '摘掉', danger: 'write', args: () => ['--off'] },
    ],
  },

  // ── 记忆维护 ─────────────────────────────────────────────────────────
  {
    id: 'recent-mem', group: 'memory', name: '近期记忆生成',
    plain: '从 决策\\ / 坑\\ / _待办.md 抽最近若干条，压成 _近期.md（开场注入的第三段）。',
    why: '人格场景归 persona-memory.mjs 管，这里默认拒绝覆盖它；其余 6 个场景原来没有生成器。',
    script: '工具\\recent-memory.mjs',
    actions: [
      { id: 'all', label: '全部重算', danger: 'write', args: () => ['生成', '--all'] },
      { id: 'dry', label: '只看计划', args: () => ['生成', '--all', '--dry'] },
      {
        id: 'one', label: '生成一个场景', danger: 'write',
        inputs: [{ key: 'scene', label: '场景', kind: 'memscene', required: true }],
        args: (v) => ['生成', '--场景', v.scene],
      },
    ],
  },
  {
    id: 'persona-mem', group: 'memory', name: '人格记忆（胡闹的大肥鱼）',
    plain: '把「她记得什么」写成带前置元数据的条目：记忆\\（长期）/ 对话\\（聊过）/ _待办.md。',
    why: '原来只有 AGENTS.md 一句「该记的事写记忆\\」，没有可执行工具 ⇒ 靠模型临场发挥，容易漏、容易写成孤儿文件。',
    script: '工具\\persona-memory.mjs',
    actions: [
      { id: 'check', label: '体检', args: () => ['体检'] },
      {
        id: 'read', label: '召回',
        inputs: [{ key: 'word', label: '关键词', kind: 'text', required: true, hint: '标题 / 正文里含这个词的条目' }],
        args: (v) => ['读', '--词', v.word],
      },
      {
        id: 'archive', label: '归档老条目', danger: 'write',
        inputs: [{ key: 'days', label: '超过几天', kind: 'number', def: '180' }],
        args: (v) => ['归档', '--天', v.days || '180'],
      },
      {
        id: 'archiveDry', label: '只看归档计划',
        inputs: [{ key: 'days', label: '超过几天', kind: 'number', def: '180' }],
        args: (v) => ['归档', '--天', v.days || '180', '--dry'],
      },
    ],
  },
  {
    id: 'persona-diary', group: 'memory', name: '写日记 / 读日记',
    plain: '让「胡闹的大肥鱼」写今天或补写某天的日记（默认只给自己看、不进开场注入）；也能读某天或最近几篇。',
    why: '每晚 23:00 自动写，漏了要能手动补；自动登记只给一个不带子命令的「跑一遍」，点下去只回一行用法。',
    script: '工具\\diary.mjs', timeout: 960000,
    actions: [
      { id: 'recent', label: '读最近 7 篇', args: () => ['读', '--最近', '7'] },
      {
        id: 'read', label: '读某天',
        inputs: [{ key: 'day', label: '日期', kind: 'text', hint: 'YYYY-MM-DD；留空 = 今天' }],
        args: (v) => ['读', '--天', v.day || ''],
      },
      { id: 'write', label: '写今天', danger: 'write', args: () => ['写'] },
      {
        id: 'writeDay', label: '补写某天', danger: 'write',
        inputs: [
          { key: 'day', label: '日期', kind: 'text', required: true, hint: 'YYYY-MM-DD' },
          { key: 'over', label: '已有日记时', kind: 'select', def: 'no', options: [{ v: 'no', t: '不覆盖（默认）' }, { v: 'yes', t: '覆盖重写' }] },
        ],
        args: (v) => ['写', '--日', v.day].concat(v.over === 'yes' ? ['--覆盖'] : []),
      },
    ],
  },
  {
    id: 'channel-mem', group: 'memory', name: '通道记忆（QQ / 飞书）',
    plain: '从引擎转录里把带通道前缀的往来捞出来，配成「他说 → 她答」写进人格的对话记忆。',
    why: '桥接插件只负责投消息，不会替她记；隔天再开口就只剩上下文里那点残影。',
    script: '工具\\channel-memory.mjs',
    actions: [
      { id: 'dry', label: '只看会记哪几条', args: () => ['--dry'] },
      { id: 'run', label: '记进去', danger: 'write', args: () => [] },
      {
        id: 'limit', label: '限量记', danger: 'write',
        inputs: [{ key: 'n', label: '本次最多', kind: 'number', def: '40' }],
        args: (v) => ['--条', v.n || '40'],
      },
    ],
  },
  {
    id: 'scene-mem-check', group: 'memory', name: '场景记忆体检',
    plain: '场景层全量 check：§五 又攒正文 / 单篇超 2 KB / 证据指空，出包前就该拦住。',
    why: '发布前检查把它当闸门挂进去了，但想单独跑一次原来只能敲命令。',
    script: '工具\\scene-memory.mjs', timeout: 180000,
    actions: [{ id: 'all', label: '全量 check', args: () => ['check', '--all'] }],
  },
  {
    id: 'scene-mem-index', group: 'memory', name: '场景记忆索引',
    plain: '分条记忆 → _索引.json（神经元按它画点、连联想边），归档条目也进索引。',
    script: '工具\\scene-memory.mjs', timeout: 180000,
    actions: [
      { id: 'all', label: '重建全部索引', danger: 'write', args: () => ['索引', '--all'] },
      {
        id: 'one', label: '重建一个场景', danger: 'write',
        inputs: [{ key: 'scene', label: '场景', kind: 'memscene', required: true }],
        args: (v) => ['索引', '--场景', v.scene],
      },
    ],
  },
  {
    id: 'mem-pack', group: 'memory', name: '记忆打包（快照 / 核对 / 恢复）',
    plain: 'git 之外再给一层完整快照：场景记忆 + 各项目 memory\\ 整目录拷贝 + sha256 清单；换机、回滚、兜底都用它。',
    why: '归档\\、项目.json、身份卡画像这些被 gitignore 的本机内容，git 救不回来，原来只能敲命令。',
    script: '工具\\memory-bundle.mjs', timeout: 600000,
    actions: [
      { id: 'pack', label: '打包一次', danger: 'write', args: () => ['打包'] },
      {
        id: 'verify', label: '核对一个包',
        inputs: [{ key: 'pack', label: '包目录', kind: 'dir', required: true }],
        args: (v) => ['核对', '--包', v.pack],
      },
      { id: 'schema', label: '升版数据契约', danger: 'write', args: () => ['升版'] },
      {
        id: 'restore', label: '恢复（先自动快照当前）', danger: 'destructive',
        inputs: [{ key: 'pack', label: '包目录', kind: 'dir', required: true }],
        args: (v) => ['恢复', '--包', v.pack],
      },
    ],
  },
  {
    id: 'profile-export', group: 'data', name: '个性化包 · 导出（换机搬人格与记忆）',
    plain: '把人格设置（persona、桌宠外观与自定义动作、关系情绪、社交回复口径、自动维护与通道偏好）、场景记忆（不含项目记忆）、聊天档案、技能、规范、表情包打成一个 .tar.gz；桌宠自带的记忆与人格不打包（归工作台），换机导入后还是原来那个她。',
    why: '安装包装程序、记忆包连项目记忆一起搬；换机器后项目不同，需要一份只带通用部分的包。',
    script: '工具\\profile-bundle.mjs', timeout: 300000,
    actions: [
      { id: 'export', label: '导出一份', danger: 'write', args: () => ['导出'] },
    ],
  },
  {
    id: 'profile-import', group: 'data', name: '个性化包 · 导入（先快照再落盘）',
    plain: '选一个 .tar.gz：先核对，再按「合并 / 覆盖」落盘；覆盖前自动快照当前数据。聊天档案不换文件、按会话合并，恢复后提示重启整壳。',
    why: '换机导入的唯一入口；默认合并只补缺，不会把新机器已有设置冲掉。',
    script: '工具\\profile-bundle.mjs', timeout: 300000,
    actions: [
      {
        id: 'list', label: '看包内容（只读）',
        inputs: [{
          key: 'pack', label: '包（.tar.gz 或解开的目录）', kind: 'file', required: true,
          pick: { title: '选择个性化包（.tar.gz）', buttonLabel: '用这个包', filters: [{ name: '个性化包', extensions: ['gz', 'tgz'] }] },
        }],
        args: (v) => ['列表', '--包', v.pack],
      },
      {
        id: 'verify', label: '核对包与本机差异（只读）',
        inputs: [{
          key: 'pack', label: '包（.tar.gz 或解开的目录）', kind: 'file', required: true,
          pick: { title: '选择个性化包（.tar.gz）', buttonLabel: '用这个包', filters: [{ name: '个性化包', extensions: ['gz', 'tgz'] }] },
        }],
        args: (v) => ['核对', '--包', v.pack],
      },
      {
        id: 'restore', label: '导入（先自动快照当前）', danger: 'destructive',
        inputs: [
          {
            key: 'pack', label: '包（.tar.gz 或解开的目录）', kind: 'file', required: true,
            pick: { title: '选择个性化包（.tar.gz）', buttonLabel: '用这个包', filters: [{ name: '个性化包', extensions: ['gz', 'tgz'] }] },
          },
          {
            key: 'mode', label: '落盘方式', kind: 'select',
            options: [{ v: '合并', t: '合并（只补缺，本机已有不动）' }, { v: '覆盖', t: '覆盖（先快照，再替换）' }],
          },
        ],
        args: (v) => ['恢复', '--包', v.pack, '--模式', v.mode || '合并'],
      },
    ],
  },
  {
    id: 'scene-mem-finish', group: 'memory', name: '场景收工',
    plain: '一条命令收尾：索引 + 近期记忆 + check + 待确认计数（漏一步会出现「写了但开场没带上」）。',
    script: '工具\\scene-memory.mjs', timeout: 180000,
    actions: [{
      id: 'one', label: '收工一个场景', danger: 'write',
      inputs: [{ key: 'scene', label: '场景', kind: 'memscene', required: true }],
      args: (v) => ['收工', '--场景', v.scene],
    }],
  },
  {
    id: 'scene-mem-maint', group: 'memory', name: '场景记忆 · 写入闸门与整理',
    plain: '相似 ≥50% 拒写、拿不准进待确认；存量条目拆分、>180 天整理归档、同主题 ≥3 条沉淀定论。',
    why: '这组原来全在命令行：待确认要人一条条 --序号 点头，拆分/整理/沉淀各有 --dry 判据。',
    script: '工具\\scene-memory.mjs', timeout: 180000,
    actions: [
      {
        id: 'pending', label: '看待确认',
        inputs: [{ key: 'scene', label: '场景', kind: 'memscene', required: true }],
        args: (v) => ['待确认', '--场景', v.scene],
      },
      {
        id: 'confirm', label: '确认一条', danger: 'write',
        inputs: [
          { key: 'scene', label: '场景', kind: 'memscene', required: true },
          { key: 'no', label: '序号', kind: 'number', required: true, hint: '待确认清单里的序号' },
        ],
        args: (v) => ['确认', '--场景', v.scene, '--序号', v.no],
      },
      {
        id: 'splitDry', label: '看拆分计划',
        inputs: [{ key: 'scene', label: '场景', kind: 'memscene', required: true }],
        args: (v) => ['拆', '--场景', v.scene, '--dry'],
      },
      {
        id: 'split', label: '拆成分条', danger: 'destructive',
        inputs: [{ key: 'scene', label: '场景', kind: 'memscene', required: true }],
        args: (v) => ['拆', '--场景', v.scene],
      },
      {
        id: 'tidy', label: '整理归档（>180 天）', danger: 'destructive',
        inputs: [
          { key: 'scene', label: '场景', kind: 'memscene', required: true },
          { key: 'days', label: '超过几天', kind: 'number', def: '180' },
        ],
        args: (v) => ['整理', '--场景', v.scene, '--days', v.days || '180'],
      },
      {
        id: 'tidyDry', label: '看整理计划',
        inputs: [
          { key: 'scene', label: '场景', kind: 'memscene', required: true },
          { key: 'days', label: '超过几天', kind: 'number', def: '180' },
        ],
        args: (v) => ['整理', '--场景', v.scene, '--days', v.days || '180', '--dry'],
      },
      {
        id: 'distill', label: '沉淀定论', danger: 'destructive',
        inputs: [{ key: 'scene', label: '场景', kind: 'memscene', required: true }],
        args: (v) => ['沉淀', '--场景', v.scene],
      },
      {
        id: 'distillDry', label: '看沉淀计划',
        inputs: [{ key: 'scene', label: '场景', kind: 'memscene', required: true }],
        args: (v) => ['沉淀', '--场景', v.scene, '--dry'],
      },
    ],
  },
  {
    id: 'mem-tool-check', group: 'memory', name: '项目记忆体检',
    plain: '项目 memory\\ 的结构 / 词表 / 证据 / 召回 / 备份 / 体量 / 新鲜度一次过；exit 0 才算健康。',
    script: '工具\\memory.mjs', timeout: 180000,
    actions: [{
      id: 'doctor', label: '体检一个项目',
      inputs: [{ key: 'project', label: '项目根目录', kind: 'dir', required: true }],
      args: (v) => ['体检', '--project', v.project],
    }],
  },
  {
    id: 'mem-selftest', group: 'memory', name: '记忆工具自检',
    plain: '在系统临时目录造样本，验 init / index / recall / card / check / migrate 与忽略规则（不碰真实项目）。',
    script: '工具\\memory-selfcheck.mjs', timeout: 180000, verify: false,
    actions: [{ id: 'run', label: '跑一遍', args: () => [] }],
  },

  // ── 自检与发布 ────────────────────────────────────────────────────────
  {
    id: 'publish-check', group: 'guard', name: '发布前检查',
    plain: '红线（本机路径 / 密钥 / sessionId 泄露）+ 可移植性 + 场景记忆闸门；出包和推仓库前跑。',
    script: '工具\\pre-release-check.mjs', timeout: 300000, verify: false,
    actions: [{ id: 'run', label: '开始检查', args: () => [] }],
  },
  {
    id: 'hunk-pick', group: 'guard', name: '摘 hunk 提交',
    plain: '一个文件被两个人改了：列出每块改动，只把属于你这几块放进暂存区；默认只看，不写索引。',
    why: '并行会话混改同一文件时，以前每次提交都要临时写脚本按块摘补丁，摘错就夹带别人的改动。',
    script: '工具\\pick-hunk.mjs',
    statusArgs: ['帮'],
    actions: [
      {
        id: 'list', label: '看这个文件有几块',
        inputs: [{ key: 'file', label: '文件（相对仓库根）', kind: 'text', required: true, hint: '例：12-源码照搬/外壳/main.js' }],
        args: (v) => ['看', '--文件', String(v.file || '')],
      },
      {
        id: 'pick-dry', label: '只挑这几块（预览）',
        inputs: [
          { key: 'file', label: '文件（相对仓库根）', kind: 'text', required: true },
          { key: 'keep', label: '留哪几块', kind: 'text', required: true, hint: '逗号分隔，如 2,5；反选用 --丢 见命令行' },
        ],
        args: (v) => ['挑', '--文件', String(v.file || ''), '--留', String(v.keep || '')],
      },
      {
        id: 'pick-apply', label: '挑完写进暂存区', danger: 'write',
        inputs: [
          { key: 'file', label: '文件（相对仓库根）', kind: 'text', required: true },
          { key: 'keep', label: '留哪几块', kind: 'text', required: true, hint: '先点「只挑这几块（预览）」核对一遍' },
        ],
        args: (v) => ['挑', '--文件', String(v.file || ''), '--留', String(v.keep || ''), '--暂存'],
      },
      {
        id: 'reset', label: '撤掉这个文件的暂存', danger: 'write',
        inputs: [{ key: 'file', label: '文件（相对仓库根）', kind: 'text', required: true, hint: '只撤索引，工作区改动原样保留' }],
        args: (v) => ['清', '--文件', String(v.file || '')],
      },
    ],
  },
  {
    id: 'pet-selftest', group: 'guard', name: '桌宠策略自检',
    plain: '审批策略 / 路由 / 主动闸门 13 项行为用例；改设置面板或路由后跑一次就知道有没有回归。',
    script: '工具\\pet-selfcheck.mjs', timeout: 180000, verify: false,
    actions: [{ id: 'run', label: '跑用例', args: () => [] }],
  },
  {
    id: 'render-selftest', group: 'guard', name: '渲染自检',
    plain: '用假 DOM 在 Node 里整份加载 renderers.js，再真调 renderers.neuron —— 拦「语法能过、运行时炸」。',
    script: '外壳\\scripts\\render-selfcheck.mjs', timeout: 180000,
    actions: [{ id: 'run', label: '跑一遍', args: () => [] }],
  },
  {
    id: 'usage-selftest', group: 'guard', name: '用量自检',
    plain: '验 外壳\\usage.js 的算法（不开窗口也能跑）。',
    script: '外壳\\scripts\\usage-selfcheck.mjs', timeout: 180000,
    actions: [{ id: 'run', label: '跑一遍', args: () => [] }],
  },
  {
    id: 'shell-test', group: 'guard', name: '外壳静态测试',
    plain: '端口单一真源 / 静默 catch / IPC 配对 / 场景契约 / 渲染器注册 / 图标唯一 / 全量语法，一次全过。',
    script: '外壳\\scripts\\test.mjs', timeout: 180000,
    actions: [{ id: 'run', label: '跑全套', args: () => [] }],
  },
  {
    id: 'undef-check', group: 'guard', name: '未定义检查（no-undef）',
    plain: '用 ESLint 的 no-undef 扫全仓：引用不存在的变量 / 函数（node --check 看不见的那类，比如换会话回滚的 body0）。',
    why: '2026-11-16 换会话回滚抛 ReferenceError 才补的：语法检查过了，作用域越界照样炸；后来全仓扫出 6 类 7 处。',
    script: '工具\\undefined-check.mjs', timeout: 180000,
    actions: [{ id: 'run', label: '扫一遍', args: () => [] }],
  },
  {
    id: 'env-selftest', group: 'guard', name: '环境自检',
    plain: '开机前那套环境体检：引擎在不在、端口通不通、场景与会话对不对得上。',
    script: '外壳\\scripts\\selfcheck.mjs', timeout: 120000,
    actions: [{ id: 'run', label: '跑一遍', args: () => [] }],
  },
  {
    id: 'env-adapt', group: 'guard', name: '环境适配（换机器）',
    plain: '换机器 / 换盘符后重算场景里的绝对路径、插件 junction、机器配置与会话 id；默认只检查，写盘要单独点。',
    why: '原来只在命令行，界面没有入口；换机后路径旧了只会表现为面板空白，不会告诉你原因。',
    script: '外壳\\scripts\\env-adapt.mjs', timeout: 180000,
    actions: [
      { id: 'check', label: '只检查', args: () => ['--json'] },
      { id: 'apply', label: '重算并写回', danger: 'write', args: () => ['--apply'] },
      { id: 'rotate', label: '重建钉空会话（会归档旧会话）', danger: 'destructive', args: () => ['--apply', '--rotate'] },
    ],
  },
  {
    id: 'patrol', group: 'guard', name: '自动巡检（一次跑完）',
    plain: '把 自检 / sessions / check-gui / 记忆体检 / 看门狗 收成一条只读巡检，结果落 外壳\\data\\巡检.json，只把有问题的项说清楚。',
    why: '原来全靠人记得手动跑，红线（面板指到已归档会话）能挂好几天；现在引擎就绪 60 秒后每天最多自动跑一次，这里给手动补跑入口。',
    script: '工具\\auto-inspect.mjs', timeout: 300000,
    actions: [
      { id: 'run', label: '跑一遍', args: () => [] },
      { id: 'json', label: '跑（机器读）', args: () => ['--json'] },
    ],
  },
  {
    id: 'engine-after', group: 'guard', name: '引擎升级后接线核对',
    plain: '壳围绕引擎内部实现做的（patch 覆盖项 / 插件落点 / 会话目录），上游一改会静默降级；升级后核一遍。',
    script: '外壳\\scripts\\engine-after.mjs', timeout: 180000,
    actions: [{ id: 'run', label: '核对', args: () => [] }, { id: 'json', label: '核对（机器读）', args: () => ['--json'] }],
  },
  {
    id: 'session-bind', group: 'guard', name: '场景与会话绑定核对',
    plain: '拿场景 json 的 sessionId / sessionTitle 去引擎逐个核对（sessions.mjs --check）；换机器、换会话之后先跑这条。',
    why: '换机搬 id 一定失效：面板会空白，但界面不会告诉你「是 id 旧了」还是「代码坏了」。',
    script: '外壳\\scripts\\sessions.mjs', timeout: 120000,
    actions: [{ id: 'check', label: '核对', args: () => ['--check'] }],
  },
  {
    id: 'rename-check', group: 'guard', name: '场景改名核对（五处对齐）',
    plain: '改了场景名 / 面板 id 之后跑：登记表 owner、记忆目录、areas 正文的「场景 id」、场景目录、记忆地图，五处漏一处就报。',
    why: '把「命令」改成「记忆」那次漏了共享登记表，图上就多出一个重复区域 + 12 条悬空边；这五处没有一处会自己报错。',
    script: '外壳\\scripts\\scene-rename-check.mjs', timeout: 120000,
    actions: [
      { id: 'run', label: '核对', args: () => [], okCodes: [1] },
      { id: 'json', label: '核对（机器读）', args: () => ['--json'], okCodes: [1] },
    ],
  },
  {
    id: 'engine-update-check', group: 'guard', name: '引擎更新检查（只读）',
    plain: '拿本机版本对上游 dist-tags，顺带看 Node 相容与端口是否被占。退出码 1 = 有新版本，2 = 连不上（断网不等于已最新）。',
    script: '工具\\engine-update-check.mjs', timeout: 120000,
    actions: [
      { id: 'run', label: '查一遍', args: () => [], okCodes: [1] },
      { id: 'json', label: '查（机器读）', args: () => ['--json'], okCodes: [1] },
      { id: 'mirror', label: '换镜像查', args: () => ['--mirror'], okCodes: [1] },
      { id: 'offline', label: '只看上次结果', args: () => ['--offline'], okCodes: [1] },
    ],
  },
  {
    id: 'engine-update', group: 'guard', name: '引擎更新（换版 / 回退）',
    plain: '查状态 → 下载装配到 staging 自证 → 备份后换入 → 探活，失败自动回退。⛔ 换版必须停机：工作台开着的时候只能查状态和备份清单。',
    why: '引擎是整目录外部依赖，升级原来只能在命令行跑一长串；壳外的 token 与生命周期归壳所有（AGENTS §8）。',
    script: '工具\\engine-update.mjs', timeout: 900000,
    actions: [
      { id: 'status', label: '看状态', args: () => ['status'] },
      { id: 'list', label: '备份清单', args: () => ['list'] },
      {
        id: 'prepare', label: '下载装配（不换）', danger: 'write',
        inputs: [{ key: 'version', label: '目标版本（空 = 上游 latest）', kind: 'text', hint: '留空走 dist-tags' }],
        args: (v) => (v.version ? ['prepare', '--version', v.version] : ['prepare']),
      },
      {
        id: 'apply', label: '换版本（先退出工作台）', danger: 'destructive',
        inputs: [{ key: 'version', label: '目标版本（空 = staging 已备好的那版）', kind: 'text' }],
        args: (v) => (v.version ? ['apply', '--version', v.version, '--yes'] : ['apply', '--yes']),
      },
      {
        id: 'rollback', label: '回退到某份备份', danger: 'destructive',
        inputs: [{ key: 'to', label: '备份目录名（空 = 最近一份）', kind: 'text', hint: '看「备份清单」里的 gen-xxxx' }],
        args: (v) => (v.to ? ['rollback', '--to', v.to] : ['rollback']),
      },
      {
        id: 'clean', label: '清旧备份（留最近 N 份）', danger: 'destructive',
        inputs: [{ key: 'keep', label: '保留份数', kind: 'number', def: '2' }],
        args: (v) => ['clean', '--keep', v.keep || '2'],
      },
    ],
  },
  {
    id: 'engine-snapshot', group: 'guard', name: '引擎配置快照（起不来时回退）',
    plain: '只存「引擎能不能起来」的配置级东西：cordis.yml / patch / package.json / 锁 + 插件启用记录；不碰源码、会话、凭证。',
    why: '改坏启动配置引擎就起不来，原来回退只能翻 外壳\\data\\engine-good。',
    script: '工具\\engine-snapshot.mjs', timeout: 180000,
    actions: [
      { id: 'save', label: '打一份正常点', danger: 'write', args: () => ['--save'] },
      { id: 'list', label: '看有哪些代', args: () => ['--list'] },
      { id: 'restore', label: '回到最近一代', danger: 'destructive', args: () => ['--restore', '--yes'] },
      {
        id: 'restoreGen', label: '回到指定一代', danger: 'destructive',
        inputs: [{ key: 'gen', label: '代（gen-xxxx）', kind: 'text', required: true }],
        args: (v) => ['--restore-gen', v.gen, '--yes'],
      },
    ],
  },
  {
    id: 'cache-clean', group: 'guard', name: '清理缓存（webview / 分区缓存）',
    plain: '回收 外壳\\data\\electron-profile 里的 Chromium 缓存，只删 Cache / Code Cache / GPUCache 这类可重建的，登录态一概不碰。默认只统计。',
    why: '浏览器缓存只增不减（实测 1.2 GB / 8 千文件），原来没有任何回收入口。',
    script: '外壳\\scripts\\clear-cache.mjs', timeout: 600000,
    actions: [
      { id: 'dry', label: '只统计（不删）', args: () => [] },
      { id: 'apply', label: '真删（先在设置里退出工作台）', danger: 'destructive', args: () => ['--apply'] },
    ],
  },
  {
    id: 'usage-ledger', group: 'guard', name: '用量账本（全量口径）',    plain: '按会话算 token 账：默认只算面板钉了的，--all 连没被钉的也算（要查「谁在偷偷烧 token」用这个）。',
    script: '工具\\usage-ledger.mjs', timeout: 120000,
    actions: [
      { id: 'all', label: '全部会话', args: () => ['--all'] },
      {
        id: 'one', label: '只看一条',
        inputs: [{ key: 'sid', label: '会话 id', kind: 'text', required: true, hint: 'session-xxxx-…' }],
        args: (v) => ['--session', v.sid],
      },
    ],
  },
  {
    id: 'outbound-selftest', group: 'guard', name: '外发闸门自检',
    plain: '跑 25 条行为用例 + 4 条代理用例：内网 / 公网 IP、路径、密钥、手机号、身份证、全角、零宽拆字、正常聊天；有漏退出码 1。',
    why: '判定本体在 外壳\\outbound-gate.js（工具\\outbound-gate.mjs 只是命令行壳）；改了规则先跑它，再让她往外说话。',
    script: '工具\\outbound-gate.mjs', timeout: 180000,
    actions: [
      { id: 'selftest', label: '跑用例', args: () => ['--自检'] },
      { id: 'status', label: '看闸门状态', args: () => ['--状态'] },
    ],
  },

  // ── 协作与通道 ────────────────────────────────────────────────────────
  {
    id: 'sync-persona', group: 'flow', name: '人格引用同步',
    plain: '换人格会话后，把场景 json 的通道卡片与 QQ 桥接 routes 一次性对齐（唯一真源 = pet.json 的 pet-ai）。',
    why: '只改一处 = 卡片读到空会话、QQ 消息投进已归档的会话。',
    script: '工具\\sync-persona-refs.mjs', statusArgs: ['--check'],
    actions: [
      { id: 'check', label: '只判断一致', args: () => ['--check'] },
      { id: 'dry', label: '看会改什么', args: () => ['--dry'] },
      { id: 'apply', label: '对齐', danger: 'write', args: () => [] },
    ],
  },
  {
    id: 'send-msg', group: 'flow', name: '跨场景发消息',
    plain: '给另一个场景留一条消息（纯文件，不调接口）：目标场景私有记忆 §〇-通知 + 共享 _跨场景通知.md。',
    script: '工具\\send-message.mjs',
    actions: [
      { id: 'list', label: '看最近消息', args: () => ['--list'] },
      {
        id: 'send', label: '发一条', danger: 'write',
        inputs: [
          { key: 'to', label: '发给哪个场景', kind: 'memscene', required: true },
          { key: 'text', label: '内容', kind: 'text', required: true, long: true },
        ],
        args: (v) => ['--to', v.to, v.text],
      },
    ],
  },
  {
    id: 'rename-session', group: 'flow', name: '会话改名',
    plain: '改引擎里的会话标题（session/rename RPC）；改完场景 json 里的 sessionTitle 也要跟着改。',
    script: '外壳\\scripts\\rename-session.mjs',
    actions: [{
      id: 'rename', label: '改名', danger: 'write',
      inputs: [
        { key: 'sid', label: '会话 id', kind: 'text', required: true, hint: 'session-xxxx-…' },
        { key: 'title', label: '新标题', kind: 'text', required: true },
      ],
      args: (v) => [v.sid, v.title],
    }],
  },
  {
    id: 'pet-runtime', group: 'flow', name: '桌宠路由与主动',
    plain: '她那层的四个判断：一句话该派给谁（路由）、现在能不能主动开口（闸门）、桥接 routes 是否指回当前会话、场景·会话·记忆一张表。',
    why: '这四件事原来只能 `node 工具\\pet.mjs 路由/能主动吗/桥接同步/场景`，人在会话里看不到她「为什么没出声」。',
    script: '工具\\pet.mjs',
    actions: [
      {
        id: 'route', label: '试一条路由',
        inputs: [{ key: 'text', label: '一句话', kind: 'text', required: true, long: true, hint: '例：B站那期视频的脚本还在吗' }],
        args: (v) => ['路由', '--文本', v.text],
      },
      {
        id: 'proactive', label: '能主动吗', okCodes: [1],
        inputs: [{ key: 'record', label: '占不占额度', kind: 'select', def: 'no', options: [{ v: 'no', t: '只查询' }, { v: 'yes', t: '记账（占这一小时一次的额度）' }] }],
        args: (v) => (v.record === 'yes' ? ['能主动吗', '--记账'] : ['能主动吗']),
      },
      { id: 'sync', label: '桥接指回当前会话', danger: 'write', args: () => ['桥接同步'] },
      { id: 'scenes', label: '场景·会话·记忆表', args: () => ['场景'] },
    ],
  },
  {
    id: 'dispatch', group: 'flow', name: '派活给项目会话',
    plain: '把一条任务投给另一个项目目录的会话：写派发单 → 投消息（自动附回执命令）→ 后台等回执。只有程序开发挂多会话，这就是它的并行口。',
    why: '原来只有 `node 工具\\dispatch.mjs --to "会话标题" "任务"`：标题要逐字对、单号要自己记、授权范围也得背参数。',
    script: '工具\\dispatch.mjs', timeout: 900000,
    actions: [
      {
        id: 'by-session', label: '指定会话派', danger: 'write',
        inputs: [
          { key: 'to', label: '会话标题或 id', kind: 'text', required: true, hint: '标题要逐字相等；拿不准就用上面「按原话派」' },
          { key: 'text', label: '任务', kind: 'text', required: true, long: true },
          { key: 'mandate', label: '本次授权范围', kind: 'text', hint: '可留空；例：只改 工具\\X.mjs，不动引擎、不提交' },
          {
            key: 'wait', label: '等不等回执', kind: 'select', def: 'wait',
            options: [{ v: 'wait', t: '等（后台等，回执自动回来）' }, { v: 'now', t: '不等（投完就返回）' }],
          },
        ],
        args: (v) => ['--to', v.to, v.text]
          .concat(v.mandate ? ['--mandate', v.mandate] : [])
          .concat(v.wait === 'now' ? ['--no-watch'] : []),
      },
      {
        id: 'dry', label: '只核对不投（空跑）',
        inputs: [
          { key: 'to', label: '会话标题或 id', kind: 'text', required: true },
          { key: 'text', label: '任务', kind: 'text', required: true, long: true },
        ],
        args: (v) => ['--to', v.to, v.text, '--dry'],
      },
    ],
  },
  {
    id: 'dispatch-watch', group: 'flow', name: '派发单巡检（看门狗）',
    plain: '超时没回执、干完没回执的单子都在这里；默认只读，要补投才点「补投」。',
    why: '派出去的单子以前只能自己翻 `引擎数据\\.dsh\\派发\\回执日志.md` 对账。',
    script: '工具\\watchdog.mjs', statusArgs: ['--json'],
    actions: [
      { id: 'check', label: '看派发单', args: () => [] },
      { id: 'all', label: '连历史一起看', args: () => ['--all'] },
      { id: 'strict', label: '严格模式（有超时就亮红）', okCodes: [1], args: () => ['--strict'] },
      { id: 'redispatch', label: '补投（把漏的再投一次）', danger: 'write', args: () => ['--补'] },
    ],
  },

  // ── 自动维护（2026-11-20）─────────────────────────────────────────────
  {
    id: 'auto-review-log', group: 'auto', name: '自动复盘日志',
    plain: '看自动复盘最近入队 / 跳过 / 失败的原因，以及壳侧常驻进程的启停记录；只读，不触发复盘。',
    why: '执行日志原来只在 data\\logs 里，界面上找不到（2026-12-03 补）。',
    script: '外壳\\scripts\\auto-review-log.mjs',
    actions: [
      { id: 'tail', label: '看最近 80 行', args: () => [] },
      { id: 'daemon', label: '只看常驻进程日志', args: () => ['--daemon'] },
      {
        id: 'more', label: '多看几行', inputs: [{ key: 'lines', label: '行数', kind: 'number', def: '200', hint: '5–500' }],
        args: (v) => ['--lines', String(Number(v.lines) || 200)],
      },
    ],
  },
  {
    id: 'auto-maint', group: 'auto', name: '自动维护（后台活）',
    plain: '自动换会话 / 记忆整理 / 巡检 / 退出清缓存 / 孤儿 staging / 崩溃回滚 / 自动复盘（变化触发）：开关、阈值、上次与下次、巡检失败项、清缓存最近结果都在这里。',
    why: '原来默认全开、只能改 JSON 或看日志：关不掉，也看不到上次跑没跑、下次什么时候。',
    script: '工具\\auto-maintain.mjs', timeout: 600000, statusArgs: ['status', '--json'], verify: false,
    actions: [
      { id: 'status', label: '看状态（含上次 / 下次）', args: () => ['status'] },
      {
        id: 'rotate', label: '改自动换会话', danger: 'write',
        inputs: [
          { key: 'enabled', label: '开关', kind: 'select', def: 'keep', options: [{ v: 'keep', t: '不变（保持当前）' }, { v: 'on', t: '开' }, { v: 'off', t: '关' }] },
          { key: 'threshold', label: '压力阈值 %', kind: 'number', def: '', hint: '留空 = 保持当前；50–100，越高越晚换' },
          { key: 'turns', label: '最少轮数', kind: 'number', def: '', hint: '留空 = 保持当前；≥1，太少会刚开就换' },
          { key: 'idle', label: '空闲分钟', kind: 'number', def: '', hint: '留空 = 保持当前；正在用就不打扰' },
          { key: 'cooldown', label: '冷却分钟', kind: 'number', def: '', hint: '留空 = 保持当前；同一面板两次之间' },
        ],
        args: (v) => ['set', '--rotate', v.enabled || 'keep', '--threshold', v.threshold || '', '--turns', v.turns || '', '--idle', v.idle || '', '--cooldown', v.cooldown || ''],
      },
      {
        id: 'toggle', label: '开关某一项', danger: 'write',
        inputs: [
          {
            key: 'key', label: '哪一项', kind: 'select', def: 'tidy',
            options: [
              { v: 'tidy', t: '自动记忆整理（每周搬归档）' },
              { v: 'inspect', t: '自动巡检（开机 60 秒后）' },
              { v: 'cache', t: '退出后清缓存' },
              { v: 'staging', t: '启动清孤儿 staging' },
              { v: 'rollback', t: '崩溃自动回滚引擎配置' },
              { v: 'review', t: '自动复盘（变化触发，不定时）' },
            ],
          },
          { key: 'enabled', label: '开关', kind: 'select', def: 'on', options: [{ v: 'on', t: '开' }, { v: 'off', t: '关' }] },
        ],
        args: (v) => ['set', '--' + v.key, v.enabled],
      },
      {
        id: 'limits', label: '改周期 / 阈值', danger: 'write',
        inputs: [
          { key: 'days', label: '记忆整理周期（天）', kind: 'number', def: '', hint: '留空 = 保持当前；1–30' },
          { key: 'hours', label: '巡检周期（小时）', kind: 'number', def: '', hint: '留空 = 保持当前；1–168' },
          { key: 'mb', label: '清缓存阈值（MB）', kind: 'number', def: '', hint: '留空 = 保持当前；100–10000，退壳后才真删' },
        ],
        args: (v) => ['set', '--tidy-days', v.days || '', '--inspect-hours', v.hours || '', '--cache-mb', v.mb || ''],
      },
      { id: 'tidy', label: '立即整理记忆（会搬归档）', danger: 'destructive', args: () => ['run', '--tidy'] },
      { id: 'inspect', label: '立即巡检', args: () => ['run', '--inspect'] },
    ],
    next: [{ id: 'cache-clean' }],
  },

  {
    id: 'package-build', group: 'guard', name: '打发布包',
    plain: '把工作台层打成可分发 zip（默认不带引擎）；内置自检不过就不出包。',
    why: '出包会写盘几百 MB，界面上是危险动作：真跑要再点一次确认。',
    script: '工具\\package-app.mjs', timeout: 900000,
    actions: [
      {
        id: 'dry', label: '只看会打什么',
        inputs: [{ key: 'out', label: '输出目录', kind: 'dir', required: true }],
        args: (v) => ['--out', v.out, '--dry'],
      },
      {
        id: 'run', label: '出包', danger: 'destructive',
        inputs: [{ key: 'out', label: '输出目录', kind: 'dir', required: true }],
        args: (v) => ['--out', v.out],
      },
      {
        id: 'withEngine', label: '连引擎一起打（≈5GB）', danger: 'destructive',
        inputs: [{ key: 'out', label: '输出目录', kind: 'dir', required: true }],
        args: (v) => ['--out', v.out, '--with-engine'],
      },
    ],
  },
];

module.exports = { GROUPS, BASE_FEATURES };
