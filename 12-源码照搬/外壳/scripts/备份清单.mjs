// 备份/回滚共用的源码清单（2026-11-19）
// 为什么单列一份：backup-gui 与 restore-gui 原来各写一份 FILES，新增顶层文件时总有一个漏 →
// 回滚时缺文件。清单只在这里维护；两边都 import 它。
// ⛔ 新增外壳顶层源码（.js / .md / 配置文件）或新增源码目录时，必须同步这里。
export const FILES = [
  // 顶层源码
  'main.js', 'preload.js', 'crash.js',
  'QQ自动注入.js', '功能台.js', '外发闸门.js', '微信通道.js',
  'QQ会话.js', 'QQ群聊.js', 'QQ能力.js', '社交档案.js', '社交档案库.js',
  '桌宠设置.js', '桌宠状态.js', '桌宠身体.js', '社交.js', '社交回复.js', '社交状态.js', '桥接.js',
  '项目切换.js', '项目搜索.js', '用量.js', '工具清单.js', '首启数据.js', '引擎引导.js',
  // 2026-11-25 ~ 11-27 新增的数据面 / 进程面（之前漏登记，回滚会丢）
  '场景能力.js', '场景配置.js', '声音.js', '数据库.js', '桌宠进程.js', '桌宠社交回声.js', '桌宠人格.js', '桌宠形象.js', '桌宠对话.js', '桌宠行为.js',
  // 2026-11-30 新增（CRUD 清单）：主会话换绑服务、会话导出/永久删除、定时任务数据面、桌宠动作表、记忆代谢、需求库
  '主会话.js', '会话管理.js', '定时任务.js', '桌宠动作.js', '记忆代谢.js', '需求库.js', '需求SQL.js',
  // 配置与入口
  'package.json', 'package-lock.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml',
  'start.vbs', 'icon.ico', 'icon.png', 'installer.nsh', '引擎源.json',
  // 说明
  '项目信息.md', '架构索引.md'
];

export const DIRS = ['renderer', 'scenarios', 'scripts', 'pet', 'ipc'];   // ipc = main.js 的 IPC 域模块（2026-11-27）
