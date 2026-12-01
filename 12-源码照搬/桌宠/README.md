# 桌宠身体（第三方源码目录）

`dsh-pet/` 是上游 `PC2005-cloud/dsh-pet` 0.4.9 的完整包（src / lib / runtime / assets），**不入库**（75MB，与 `引擎/` 同类：按版本整包取）。上游锚点：tag `v0.4.9` / commit `4e589f6d`（2026-11-27 核对）。

首次拉仓 / 换机器 / 升级后，在仓库根跑一次：

```powershell
node 12-源码照搬\工具\pet-body.mjs install     # 取包 + 解压 + 装生产依赖
node 12-源码照搬\工具\pet-body.mjs check       # 体检（源码 / 依赖 / 素材 / Electron / 路由段）
node 12-源码照搬\工具\pet-body.mjs status      # 壳有没有把它拉起来
```

接入代码（入仓的只有这些）：

- `12-源码照搬\外壳\pet-process.js` —— 壳托管独立模式：拉进程 / 读端口与令牌 / 退出收干净
- `12-源码照搬\外壳\pet-behavior.js` —— 空闲动作导演：按情绪 / 作息 / 空闲态选动作，走 dsh-pet `/anim`；工作状态仍归 `work-status`；`intentOf()` 识别「歇着吧 / 起来吧」等状态命令并接 `/sleep`、`/wake`，也接 `pet-actions.js` 的动作命令；输入框手动动作会用 `manualUntil` 暂停自动点播 30 秒（2026-11-30）
- `12-源码照搬\外壳\pet-actions.js` —— 动作名唯一真源：收全 114 个 `assets/webm` 动作名 + 常用语义别名，状态 / 动作命令都从这里查
- `12-源码照搬\外壳\pet-body.js` —— 薄 HTTP 客户端（状态 / 气泡 / 待办 / 菜单 / 睡觉与叫醒）
- `12-源码照搬\外壳\pet-appearance.js` —— 形象面板数据面：读 / 写 display / size / sizePercent / position / fixed / font / clickSound / confine，写前留 `.before-appearance`，不碰人格正文（2026-11-27）
- `12-源码照搬\外壳\pet-dialog.js` —— 桌面「对话」输入框的本地桥：一句话投人格主会话，等本轮 `turn/end`，回复推桌面气泡；只收文字（2026-11-27）
- `12-源码照搬\外壳\pet-social-echo.js` —— 社交通道新消息 → 桌面气泡（只回显，不生成/不发送）
- `12-源码照搬\桌宠\patch\workbench-menu.mjs` —— 给 `runtime/electron-helper` 打工作台模式补丁（只收工作台已有的重复入口，dsh-pet 独有能力保留；install 自动重打）
- `12-源码照搬\工具\pet-body.mjs` —— 源码 / 依赖 / 素材的安装与体检
- `12-源码照搬\工具\pet-upstream-monitor.mjs` —— 只查上游形象 / 动作更新，可暂存到 `桌宠\上游更新\`，不覆盖本地（2026-11-27）
- `12-源码照搬\说明\桌宠接入.md` —— 机制、边界、社交通道联动、命令、排障

许可：代码 MIT；形象 / 动画素材 CC BY-NC-SA 4.0（不得商用）。署名与约束见 `12-源码照搬\说明\第三方素材署名.md`。
