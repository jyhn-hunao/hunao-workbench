// 备份/回滚共用的源码清单（2026-11-19）
// 为什么单列一份：backup-gui 与 restore-gui 原来各写一份 FILES，新增顶层文件时总有一个漏 →
// 回滚时缺文件。清单只在这里维护；两边都 import 它。
// ⛔ 新增外壳顶层源码（.js / .md / 配置文件）或新增源码目录时，必须同步这里。
export const FILES = [
  // 顶层源码
  'main.js', 'preload.js', 'crash.js',
  'qq-auto-inject.js', 'feature-console.js', 'feature-console-data.js', 'outbound-gate.js', 'outbound-gate-policy.js', 'wechat-channel.js',
  'qq-session.js', 'qq-group.js', 'qq-capability.js', 'social-profile.js', 'social-profile-store.js',
  'pet-settings.js', 'pet-state.js', 'pet-body.js', 'social.js', 'social-reply.js', 'social-state.js', 'social-state-model.js', 'bridge.js',
  'project-switch.js', 'project-search.js', 'usage.js', 'tool-manifest.js', 'first-run-data.js', 'engine-bootstrap.js',
  // 2026-11-25 ~ 11-27 新增的数据面 / 进程面（之前漏登记，回滚会丢）
  'scene-capability.js', 'scene-config.js', 'sound.js', 'database.js', 'pet-process.js', 'pet-social-echo.js', 'pet-persona.js', 'pet-appearance.js', 'pet-dialog.js', 'pet-behavior.js',
  // 2026-11-30 新增（CRUD 清单）：主会话换绑服务、会话导出/永久删除、定时任务数据面、桌宠动作表、记忆代谢、需求库
  'main-session.js', 'session-manager.js', 'cron-jobs.js', 'pet-actions.js', 'memory-metabolism.js', 'requirement-store.js', 'requirement-sql.js',
  // 2026-12-01：main.js 按域拆出的顶层模块（35 个）。不登记的话回滚只还原 main.js，
  //   它 require 的这些模块全缺失 ⇒ 回滚后直接打不开（check-gui 第 10.5 项会报「回滚会漏」）。
  'auto-maintenance.js', 'auto-review.js', 'base-utils.js', 'bili-account.js', 'boot-recover.js',
  'cache-hint.js', 'dispatch-tools.js', 'engine-download.js', 'engine-http.js', 'engine-lifecycle.js',
  'engine-update.js', 'external-links.js', 'git-ignore.js', 'market-source.js', 'model-platforms.js',
  'oa-context.js', 'orphan-partitions.js', 'pet-body-service.js', 'pet-memes.js', 'preview-window.js',
  'qwen-image.js', 'reload-channel.js', 'scene-tabs.js', 'session-ownership.js', 'session-rotate.js',
  'session-scope.js', 'site-server.js', 'start-guard.js', 'sticker-service.js', 'stock-store.js',
  'timer-tick.js', 'topbar-service.js', 'webai-bridge.js', 'window-manager.js',
  // 2026-12-03 ~ 12-04：工单存储/策略、B 站入站、git worker 线程（漏登记，回滚会丢）
  'ticket-store.js', 'ticket-policy.js', 'bili-inbox.js', 'git-worker.js',
  // 配置与入口
  'package.json', 'package-lock.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml',
  'start.vbs', 'icon.ico', 'icon.png', 'installer.nsh', 'engine-source.json',
  // 说明
  '架构索引.md'
];

export const DIRS = ['renderer', 'scenarios', 'scripts', 'pet', 'ipc'];   // ipc = main.js 的 IPC 域模块（2026-11-27）
