'use strict';
// qwen-image.js（2026-12-02）—— 千问生图调用器（只服务表情包生成）
//
// 为什么要这一层：微信表情包原来的千问生成在 2026-11-23 随个性化形象一起删了，
// 现在只恢复「按需画一张表情包」，不做通用绘图台。
//
// 三种协议按 baseUrl 自动选，不要求用户懂：
//   1. OpenAI 兼容（baseUrl 含 compatible-mode 或 /images/generations）：
//      POST {baseUrl} {model,prompt,n,size} → data[].url / b64_json，同步返回。
//   2. DashScope 多模态同步（baseUrl 含 multimodal-generation）：qwen-image / qwen-image-2.x 走这条，
//      POST {model,input:{messages:[{role,content:[{text}]}]},parameters:{size,n}} → output.choices[].message.content[].image。
//   3. DashScope 异步（其余，默认）：POST {baseUrl} + X-DashScope-Async → task_id，
//      轮询 {origin}/api/v1/tasks/{id} 直到 SUCCEEDED，取 output.results[].url。
//
// 只返回本地文件路径；下载失败、任务失败、超时都返回明确 error，不静默吞。

const fs = require('fs');
const path = require('path');

const DEFAULT_BASE = 'https://dashscope.aliyuncs.com/api/v1/services/aigc/text2image/image-synthesis';
const DEFAULT_MODEL = 'qwen-image';
const DEFAULT_CATEGORY = '工作台';
const POLL_MS = 2000;
const MAX_WAIT_MS = 120000;

// 千问配置是「表情包公共配置」：所有通道共用一份，落外壳 data\qwen-image.json。
const DATA_DIR = process.env.DSH_SHELL_DATA || path.join(__dirname, 'data');
const CONFIG_FILE = path.join(DATA_DIR, 'qwen-image.json');

/** 历史位置：微信 home 下的旧配置（只读兜底，不写回去）。home 取壳自己的微信通道配置。 */
function legacyConfigFiles(home) {
  const out = [];
  const h = String(home || '').trim();
  if (h) out.push(path.join(h, 'data', 'qwen-image.json'));
  if (!h) {
    try {
      const w = JSON.parse(fs.readFileSync(path.join(DATA_DIR, '微信通道.json'), 'utf8'));
      if (w && w.whaleHome) out.push(path.join(String(w.whaleHome), 'data', 'qwen-image.json'));
    } catch (e) { /* 可静默：没有微信通道配置就没有历史位置，按未配置处理 */ }
  }
  return out;
}

function normalizeConfig(raw) {
  const j = raw && typeof raw === 'object' ? raw : {};
  return {
    apiKey: String(j.apiKey || '').trim(),
    baseUrl: String(j.baseUrl || DEFAULT_BASE).trim().slice(0, 300),
    model: String(j.model || DEFAULT_MODEL).trim().slice(0, 80),
    category: String(j.category || DEFAULT_CATEGORY).replace(/[\\/:*?"<>|\r\n]/g, '').slice(0, 20) || DEFAULT_CATEGORY,
    chat: String(j.chat || '').replace(/[\r\n]/g, '').slice(0, 160),
    auto: j.auto !== false,
    autoMax: Math.max(1, Math.min(30, Number(j.autoMax) || 8)),
    updatedAt: Number(j.updatedAt || 0)
  };
}

/**
 * 读公共配置：先读 data\qwen-image.json，再读历史位置（微信 home）。
 * 所有通道（QQ / 微信 / AI 工具）都从这一个入口拿 Key，别再各自解析一份。
 */
function readConfig(extraFiles) {
  const files = [CONFIG_FILE].concat(Array.isArray(extraFiles) ? extraFiles : []).concat(legacyConfigFiles());
  for (const file of files) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (raw && typeof raw === 'object' && (raw.apiKey || raw.baseUrl || raw.model)) {
        return Object.assign(normalizeConfig(raw), { file: file });
      }
    } catch (e) { /* 可静默：单个候选不存在/坏掉就换下一个，全都没有按未配置处理 */ }
  }
  return Object.assign(normalizeConfig({}), { file: CONFIG_FILE });
}

function isCompat(baseUrl) {
  const u = String(baseUrl || '').toLowerCase();
  return u.includes('compatible-mode') || u.includes('/images/generations');
}

// qwen-image 原生走多模态生成接口；这个接口是同步的，带 X-DashScope-Async 会被 403。
function isMultimodal(baseUrl) {
  return String(baseUrl || '').toLowerCase().includes('multimodal-generation');
}

function originOf(baseUrl) {
  try { return new URL(baseUrl).origin; } catch (e) { return ''; /* 可静默：baseUrl 非法时轮询地址为空，提交阶段会先报错 */ }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errText(payload, fallback) {
  if (!payload) return fallback;
  const e = payload.error || payload;
  if (typeof e === 'string') return e;
  return String(e.message || e.code || payload.message || fallback);
}

/** 把一张网络图存到本地；返回路径。 */
async function download(url, dest) {
  const r = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error('下载图片失败 HTTP ' + r.status);
  const buf = Buffer.from(await r.arrayBuffer());
  if (!buf.length) throw new Error('下载到的图片为空');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, buf);
  return dest;
}

/** OpenAI 兼容：一次返回 n 张。 */
async function generateCompat(opts) {
  const body = {
    model: opts.model,
    prompt: opts.prompt,
    n: opts.n,
    size: String(opts.size || '1024x1024').replace('*', 'x')
  };
  const r = await fetch(opts.baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + opts.apiKey },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90000)
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { /* 可静默：非 JSON 时下面按原始文本报错 */ }
  if (!r.ok) throw new Error('生图接口 HTTP ' + r.status + '：' + errText(json, text.slice(0, 160)));
  const items = (json && Array.isArray(json.data)) ? json.data : [];
  if (!items.length) throw new Error('生图接口没有返回图片：' + errText(json, text.slice(0, 160)));
  const out = [];
  for (const item of items) {
    if (item && item.url) out.push({ url: String(item.url) });
    else if (item && item.b64_json) out.push({ b64: String(item.b64_json) });
  }
  if (!out.length) throw new Error('生图接口返回里没有 url / b64_json');
  return out;
}

/** DashScope 多模态生成（同步）：qwen-image / qwen-image-2.x，一次可出 n 张。 */
async function generateMultimodal(opts) {
  const body = {
    model: opts.model,
    input: { messages: [{ role: 'user', content: [{ text: opts.prompt }] }] },
    parameters: {
      size: String(opts.size || '1328*1328').replace('x', '*'),
      n: Math.max(1, Math.min(4, Number(opts.n) || 1)),
      prompt_extend: true,
      watermark: false
    }
  };
  const r = await fetch(opts.baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + opts.apiKey },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180000)
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { /* 可静默：非 JSON 时下面按原始文本报错 */ }
  if (!r.ok) throw new Error('生图接口 HTTP ' + r.status + '：' + errText(json, text.slice(0, 160)));
  const choices = (json && json.output && Array.isArray(json.output.choices)) ? json.output.choices : [];
  const out = [];
  for (const c of choices) {
    const msg = (c && c.message) || {};
    const parts = Array.isArray(msg.content) ? msg.content : [];
    for (const part of parts) {
      if (part && part.image) out.push({ url: String(part.image) });
      else if (part && part.url) out.push({ url: String(part.url) });
    }
    if (msg.image) out.push({ url: String(msg.image) });
  }
  if (!out.length) {
    const reason = json && json.output && json.output.message ? json.output.message : text.slice(0, 200);
    throw new Error('生图接口没有返回图片：' + String(reason || ''));
  }
  return out;
}

/** DashScope 异步：提交任务 → 轮询 → 结果 URL。 */
async function generateAsync(opts) {
  const body = {
    model: opts.model,
    input: { prompt: opts.prompt },
    parameters: { size: String(opts.size || '1024*1024'), n: opts.n }
  };
  const submit = await fetch(opts.baseUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + opts.apiKey,
      'X-DashScope-Async': 'enable'
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000)
  });
  const submitText = await submit.text();
  let submitJson = null;
  try { submitJson = JSON.parse(submitText); } catch (e) { /* 可静默：非 JSON 时下面按原始文本报错 */ }
  if (!submit.ok) throw new Error('提交生图任务失败 HTTP ' + submit.status + '：' + errText(submitJson, submitText.slice(0, 160)));
  const taskId = submitJson && submitJson.output && submitJson.output.task_id;
  if (!taskId) throw new Error('提交生图任务没有返回 task_id：' + errText(submitJson, submitText.slice(0, 160)));

  const origin = originOf(opts.baseUrl);
  const taskUrl = origin + '/api/v1/tasks/' + encodeURIComponent(taskId);
  const started = Date.now();
  while (Date.now() - started < MAX_WAIT_MS) {
    await sleep(POLL_MS);
    const r = await fetch(taskUrl, {
      headers: { Authorization: 'Bearer ' + opts.apiKey },
      signal: AbortSignal.timeout(15000)
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) { /* 可静默：非 JSON 时下面按原始文本报错 */ }
    if (!r.ok) throw new Error('查询生图任务失败 HTTP ' + r.status + '：' + errText(json, text.slice(0, 160)));
    const output = (json && json.output) || {};
    const status = String(output.task_status || '').toUpperCase();
    if (status === 'SUCCEEDED') {
      const results = Array.isArray(output.results) ? output.results : [];
      const out = results.filter((x) => x && x.url).map((x) => ({ url: String(x.url) }));
      if (!out.length) throw new Error('生图任务成功但没有图片 URL');
      return out;
    }
    if (status === 'FAILED' || status === 'CANCELED' || status === 'UNKNOWN') {
      throw new Error('生图任务失败：' + errText(output, status || '未知状态'));
    }
  }
  throw new Error('生图超时（' + Math.round(MAX_WAIT_MS / 1000) + ' 秒）');
}

/**
 * 生成表情包并落盘。
 * @param {object} opts
 *   apiKey / baseUrl / model / prompt / n / size / dir / prefix
 * @returns {Promise<{ok:true, files:string[]} | {ok:false, error:string}>}
 */
async function generateStickers(opts) {
  const o = opts || {};
  const apiKey = String(o.apiKey || '').trim();
  if (!apiKey) return { ok: false, error: '未配置千问 API Key' };
  const baseUrl = String(o.baseUrl || DEFAULT_BASE).trim();
  const model = String(o.model || DEFAULT_MODEL).trim();
  const prompt = String(o.prompt || '').trim();
  if (!prompt) return { ok: false, error: '生成提示词为空' };
  const n = Math.max(1, Math.min(8, Number(o.n) || 4));
  const dir = String(o.dir || '').trim();
  if (!dir) return { ok: false, error: '没有指定保存目录' };
  const prefix = String(o.prefix || 'sticker').replace(/[\\/:*?"<>|]/g, '').slice(0, 20) || 'sticker';

  let items = [];
  try {
    if (isCompat(baseUrl)) items = await generateCompat({ apiKey, baseUrl, model, prompt, n, size: o.size });
    else if (isMultimodal(baseUrl)) items = await generateMultimodal({ apiKey, baseUrl, model, prompt, n, size: o.size });
    else items = await generateAsync({ apiKey, baseUrl, model, prompt, n, size: o.size });
  } catch (e) { /* 可静默：异常已转成 error 文本返回，调用方会显示原因 */
    return { ok: false, error: String((e && e.message) || e) };
  }

  const files = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const dest = path.join(dir, prefix + '-' + Date.now() + '-' + i + '.png');
    try {
      if (item.url) {
        files.push(await download(item.url, dest));
      } else if (item.b64) {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(dest, Buffer.from(item.b64, 'base64'));
        files.push(dest);
      }
    } catch (e) { /* 可静默：异常已转成 error 文本返回，并带回已成功的图 */
      return { ok: false, error: '保存第 ' + (i + 1) + ' 张失败：' + String((e && e.message) || e), files: files };
    }
  }
  if (!files.length) return { ok: false, error: '生成成功但没有可保存的图片' };
  return { ok: true, files: files };
}

module.exports = {
  generateStickers,
  readConfig,
  CONFIG_FILE,
  DEFAULT_BASE,
  DEFAULT_MODEL,
  DEFAULT_CATEGORY,
  isCompat,
  isMultimodal
};
