'use strict';
// model-platforms.js（2026-12-03）—— 模型平台的「控制台 / 充值 / API 接入」元数据，唯一真源。
//
// 只描述平台事实（控制台 / 计费页 / API 基址 / 密钥环境变量），不发请求、不读密钥；
// 密钥是否已配由 ipc/prefs.js 现查环境变量 / .credentials.yaml / 表情包生图配置后填。
// 谁在用：ipc/prefs.js 的 models:consoles / models:open-console；渲染层「工具」「模型」弹窗与余额悬浮卡。
// ⛔ 新增平台只改这里；内嵌网页的站点表在 renderer\renderers.js 的 WEB_AI（key 一一对应）。

const PLATFORMS = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    short: 'DeepSeek',
    consoleUrl: 'https://platform.deepseek.com/usage',
    rechargeUrl: 'https://platform.deepseek.com/top_up',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    apiBase: 'https://api.deepseek.com',
    keyEnv: 'DEEPSEEK_API_KEY',
    chatProvider: /deepseek/i,
    builtin: true
  },
  {
    id: 'qwen',
    name: '千问 AI 平台',
    short: '千问',
    consoleUrl: 'https://platform.qianwenai.com/home/billing/overview',
    rechargeUrl: 'https://platform.qianwenai.com/home/billing/overview',
    keyUrl: 'https://platform.qianwenai.com/home/api-keys',
    apiBase: 'https://maas.qianwenaiapi.com/compatible-mode/v1',
    keyEnv: 'DASHSCOPE_API_KEY',
    chatProvider: /qwen|dashscope|bailian|tongyi|qianwen|qianwenaiapi|maas/i,
    builtin: false
  },
  {
    id: 'ark',
    name: '火山方舟',
    short: '火山方舟',
    consoleUrl: 'https://console.volcengine.com/ark',
    rechargeUrl: 'https://console.volcengine.com/finance/',
    keyUrl: 'https://ark.volcengine.com/region:cn-beijing/apikey',
    apiBase: 'https://ark.cn-beijing.volces.com/api/v3',
    keyEnv: 'ARK_API_KEY',
    chatProvider: /ark|volc|doubao/i,
    builtin: false
  }
];

module.exports = { PLATFORMS };
