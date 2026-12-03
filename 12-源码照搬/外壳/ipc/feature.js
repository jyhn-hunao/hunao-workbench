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
  const autoMaint = ctx.autoMaint;

  // 2026-12-03：自动化台账由 auto-maintenance 自己声明（谁跑、什么时候跑、有没有开关），
  // 这里只往 desk 上挂一份，不让界面去猜哪些事在后台自己跑。
  ipcMain.handle('feature:list', () => {
    const d = featureDesk.list();
    try {
      d.automations = (autoMaint && typeof autoMaint.automations === 'function') ? autoMaint.automations() : [];
    } catch (e) {
      d.automations = [];
      d.automationError = String((e && e.message) || e);
      console.warn('[feature] 自动化台账读不到：' + d.automationError);
    }
    return d;
  });
  ipcMain.handle('feature:run', (e, id, actionId, inputs) => featureDesk.run(id, actionId, inputs));
  ipcMain.handle('feature:status', () => featureDesk.status());
  ipcMain.handle('feature:config:get', () => featureDesk.configGet());
  ipcMain.handle('feature:config:set', (e, patch) => featureDesk.configSet(patch));
  ipcMain.handle('feature:kill', (e, id, actionId) => featureDesk.kill(id, actionId));
};
