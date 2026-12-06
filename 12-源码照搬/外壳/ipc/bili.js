// ipc/bili.js —— B站评论 @ 入站的 2 个通道（2026-12-04）
//
// 数据面在 工具\bili-inbox.mjs，壳侧服务是 外壳\bili-inbox.js（装配层建实例、经 ctx 传入）。
// 这里只做三件事：查状态（只读）、立即检查（起一轮 轮询 --go）。
// ⛔ 不要在这里复制「有没有回成」的判定；面板读数一律走 biliInbox.status()。
module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const biliInbox = ctx.biliInbox;

  ipcMain.handle('bili:inbox-status', () => ({ ok: true, channel: biliInbox.status() }));

  // 立即检查：社交 → 通道 → B站卡片的「检查」按钮；返回工具跑完的那一份 JSON
  ipcMain.handle('bili:poll-now', () => biliInbox.pollNow());
};
