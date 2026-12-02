// ipc/wechat.js —— 由 工具\ipc-split.mjs 从 main.js 搬出（2026-11-27 · M2 第四刀）
//
// 只负责「把 IPC 通道接到 service 上」；service 实例、常量、日志一律经 ctx 进来，
// ⛔ 不 require('../main')（会循环），⛔ 不在这里 new 任何 service（退出清理要拿同一个对象）。
// 搬出的 21 个通道：wechat:status wechat:start wechat:stop wechat:selfcheck wechat:send-test wechat:pin-account wechat:settings-get wechat:settings-save wechat:sync-breeze wechat:vision-test wechat:sticker-status wechat:sticker-generate wechat:sticker-send wechat:moments-read wechat:moments-action wechat:moments-result wechat:moments-snapshot wechat:diary-generate wechat:diary-read wechat:reminders-list wechat:reminder-cancel

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain
  const wechatService = ctx.wechatService
  const qqMediaService = ctx.qqMediaService
  // ↓↓↓ 以下语句从 main.js 原样搬出，改动请回原注释核对语义
  ipcMain.handle('wechat:status', () => wechatService.status());
  ipcMain.handle('wechat:start', () => wechatService.start());
  ipcMain.handle('wechat:stop', () => wechatService.stop());
  ipcMain.handle('wechat:selfcheck', () => wechatService.selfCheck());
  ipcMain.handle('wechat:send-test', (e, args) => wechatService.sendTest(args || {}));
  ipcMain.handle('wechat:pin-account', (e, args) => wechatService.pinAccount(args || {}));
  ipcMain.handle('wechat:settings-get', () => wechatService.settingsGet());
  ipcMain.handle('wechat:settings-save', (e, args) => wechatService.saveSettings(args || {}));
  ipcMain.handle('wechat:sync-breeze', () => wechatService.syncBreeze(qqMediaService.breezeConfig()));
  ipcMain.handle('wechat:vision-test', () => wechatService.visionTest());
  ipcMain.handle('wechat:sticker-status', (e, args) => wechatService.stickerStatus(args || {}));
  ipcMain.handle('wechat:sticker-generate', (e, args) => wechatService.stickerGenerate(args || {}));
  ipcMain.handle('wechat:sticker-send', (e, args) => wechatService.stickerSend(args || {}));
  ipcMain.handle('wechat:moments-read', (e, args) => wechatService.momentsRead(args || {}));
  ipcMain.handle('wechat:moments-action', (e, args) => wechatService.momentsAction(args || {}));
  ipcMain.handle('wechat:moments-result', (e, args) => wechatService.momentsResult((args && args.id) || ''));
  ipcMain.handle('wechat:moments-snapshot', () => wechatService.momentsSnapshot());
  ipcMain.handle('wechat:diary-generate', () => wechatService.diaryGenerate());
  ipcMain.handle('wechat:diary-read', () => wechatService.diaryRead());
  ipcMain.handle('wechat:reminders-list', () => wechatService.remindersList());
  ipcMain.handle('wechat:reminder-cancel', (e, args) => wechatService.reminderCancel((args && args.id) || ''));
};
