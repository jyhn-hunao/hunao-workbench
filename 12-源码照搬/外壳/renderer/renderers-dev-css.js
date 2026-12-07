// 渲染分区 · dev-harness CSS（2026-12-07 超线拆分）
//
// 只放 harness 面板的纯样式字符串：右栏 / 右栏抽屉 / 聊天气泡。
// 这些字符串不依赖面板 meta，提到分区文件后 renderers-dev.js 直接调用。
/* global */
function devCssRightbar() {
  return [
    '[class*="frame"][data-rightbar-collapsed]:not([data-rightbar-fullscreen]) > [data-rightbar-col] { display: none !important; }',
    // 层级压在 shell.overlay(20) 之下：菜单 / 弹层还得浮在抽屉上面
    '[class*="frame"] > [data-rightbar-col] { z-index: 15; }',
    // 引擎按面板宽算出的 panel 宽（约 45%）可能比抽屉容器大：限到 100%，别顶出容器外
    '[class*="frame"] [data-rightbar-col] [data-sidebar-right-panel] { max-width: 100% !important; }',
    // 全屏呈现：引擎此时给右栏的轨道宽是 0，不跨格就只剩 0 宽
    '[class*="frame"][data-rightbar-fullscreen] > [data-rightbar-col] {' +
      ' grid-area: 1 / 1 / 2 / -1 !important;' +
      ' width: 100% !important;' +
      ' }'
  ].join('\n');
}

function devCssRightbarDrawer() {
  return [
    // 单列布局里右栏没有自己的列：与对话列同格、右对齐，等同一张从右边滑出的抽屉
    '[class*="frame"][style*="grid-template-columns"]:not([data-rightbar-fullscreen]) > [data-rightbar-col] {' +
      ' grid-area: 1 / 1 / 2 / -1 !important;' +
      ' justify-self: end !important;' +
      ' width: min(560px, 58%) !important;' +
      ' max-width: 100% !important;' +
      ' box-sizing: border-box !important;' +
      ' background: var(--dsw-alias-bg-base, #fff);' +
      ' border-left: 1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.28));' +
      ' box-shadow: -16px 0 40px rgba(0, 0, 0, .18);' +
      ' }'
  ].join('\n');
}

function devCssBubble() {
  return [
    // 0. 整条对话流收紧一点（引擎默认 16px，聊天观感偏松；只影响本面板）
    '[data-chat-flow] { --dsh-chat-flow-gap: 12px; }',
    // 1. 过程区整块不显示（思考、工具调用、子代理步骤都在里面）
    '[data-chat-flow] [data-chat-flow-kind="turn-process"]:not([data-turn-process-answer]) { display: none !important; }',
    '[data-chat-flow] [data-turn-process] { display: none !important; }',
    '[data-chat-flow] [data-step-process] { display: none !important; }',
    // 2. 助手回答：左侧气泡
    //    层次用 bg-layer-2（比页面底高一档，浅/深主题都可见），border-l2 细边撑住轮廓；
    //    左下角留小圆角当"说话方向"，与用户气泡的右下小圆角对称。
    '[data-chat-flow] [data-chat-flow-kind="assistant-step"] {' +
      ' box-sizing: border-box;' +
      ' max-width: 88%;' +
      ' margin: 0 0 8px;' +
      ' padding: 12px 16px;' +
      ' background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.10));' +
      ' border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.26));' +
      ' border-radius: var(--dsw-radius-lg, 14px) var(--dsw-radius-lg, 14px) var(--dsw-radius-lg, 14px) 6px;' +
      ' }',
    // 2.1 同一条回复被拆成多步时贴紧，别变成一摞卡片
    '[data-chat-flow] [data-chat-flow-kind="assistant-step"] + [data-chat-flow-kind="assistant-step"] { margin-top: -2px; }',
    // 3. 用户气泡：引擎自带背景与对齐，只统一圆角，右下收小与助手气泡对称
    '[data-chat-flow] [class*="bubble"] { border-radius: var(--dsw-radius-lg, 14px) var(--dsw-radius-lg, 14px) 6px var(--dsw-radius-lg, 14px) !important; }',
    // 4. 输入条同款圆角；聚焦时才出描边（平时不抢视线）
    '[data-composer-card] { border-radius: var(--dsw-radius-lg, 14px); }',
    '[data-composer-card]:focus-within { border-color: var(--dsw-alias-border-l3, rgba(127,127,127,.45)); }',
    // 5. 过程里的工具卡万一没被上面覆盖到（引擎把节点提到顶层时），也收掉
    '[data-chat-flow] [data-chat-flow-key][data-chat-flow-kind="tool-call"],' +
      '[data-chat-flow] [data-chat-flow-key][data-chat-flow-kind="tool-result"] { display: none !important; }'
  ].join('\n');
}
