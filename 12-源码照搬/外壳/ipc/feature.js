// ipc/feature.js —— 从 main.js 搬出（2026-12-01 · M2 第四刀 · 批 2）
//
// 只负责「把 IPC 通道接到功能台服务上」；featureDesk 实例留在装配层（退出清理要拿同一个对象），
// ⛔ 不 require('../main')，⛔ 不在这里 new 服务。
// 搬出的 6 个通道：feature:list feature:run feature:status feature:config:get feature:config:set feature:kill
//
// 这一簇是纯转发：6 个通道各一行、只碰 featureDesk 一个依赖 —— 拆它不改任何行为，
//   用来把「批处理搬运」的节奏跑顺。

module.exports = function register(ctx) {
  const ipcMain = ctx.ipcMain;
  const featureDesk = ctx.featureDesk;

  ipcMain.handle('feature:list', () => featureDesk.list());
  ipcMain.handle('feature:run', (e, id, actionId, inputs) => featureDesk.run(id, actionId, inputs));
  ipcMain.handle('feature:status', () => featureDesk.status());
  ipcMain.handle('feature:config:get', () => featureDesk.configGet());
  ipcMain.handle('feature:config:set', (e, patch) => featureDesk.configSet(patch));
  ipcMain.handle('feature:kill', (e, id, actionId) => featureDesk.kill(id, actionId));
};
