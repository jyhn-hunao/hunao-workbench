// 命令护栏 —— DSH 引擎插件：在工具**派发前**拦住不可逆的危险命令。
//
// 为什么需要它（2026-11-30）：工作台只剩一个 agent preset（pet），8 个 UI 场景共用全套工具，
// 权限边界只写在人格卡（「动钱动账号走回执」）与铁律里 —— 那是文字纪律，不是硬门。
// 工具面按场景收窄在引擎 0.2.2 走不通（tool-policy 的 allow/deny 两个坑见 cordis.patch.yml），
// 但「哪些命令一律不许跑」可以在这里硬拦，且与场景无关（生活工位也不该能盘格式化）。
//
// 挂载点：`tools/pre-execute`（waterfall，可 allow / deny / cancel / ask），与 省token守卫 同一处。
// 两种模式（由 patch 里 config.mode 决定）：
//   enforce（默认）：命中规则返回 {kind:'deny'}，模型看到拒绝原因并改路子；
//   shadow       ：只记日志、不拦 —— 先看误伤率再收紧。
//
// 不碰会话、不写场景；日志写 <DSH_HOME>/storages/command-guard.jsonl（只记规则名 / 命令前 200 字 / 场景）。
import fs from 'node:fs';
import path from 'node:path';
import { classify, decide } from './rules.js';

export const name = 'command-guard';

function dshHome() {
  return process.env.DSH_HOME || process.env.DSH_CUSTOMER_HOME || '';
}

function logFile(config) {
  if (config && config.logFile) return String(config.logFile);
  const home = dshHome();
  const base = home || path.join(process.cwd(), '.dsh');
  return path.join(base, 'storages', 'command-guard.jsonl');
}

function appendLine(file, obj) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(obj) + '\n', 'utf8');
  } catch { /* 写不了日志绝不影响主流程 */ }
}

/** 当前工位（壳切场景时写 外壳\data\当前场景.json）——只进日志，方便以后按场景收紧；拦不拦与场景无关 */
function sceneNow() {
  const f = process.env.WORKBENCH_SCENE_STATE;
  if (!f) return '';
  try {
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    return String((j && (j.sceneId || j.sceneDir)) || '');
  } catch { return ''; }
}

export function apply(ctx, config) {
  const mode = (config && config.mode) === 'shadow' ? 'shadow' : 'enforce';
  const file = logFile(config);

  // 1. 只在工具派发前介入：纯规则判定，命中就拦；护栏自己出错一律放行
  ctx.on('tools/pre-execute', async (exec, next) => {
    try {
      if (!exec || !exec.name) return next();
      const args = exec.arguments || exec.args || {};
      const call = classify(exec.name, args);
      if (!call) return next();
      const hit = decide(call);
      if (!hit) return next();

      const agent = exec.agent || null;
      appendLine(file, {
        at: new Date().toISOString(),
        mode: mode,
        rule: hit.rule,
        tool: exec.name,
        scene: sceneNow(),
        command: String(call.command || '').slice(0, 200),
        agent: (agent && (agent.sessionId || agent.id)) || '',
      });

      if (mode !== 'enforce') return next();
      return { kind: 'deny', reason: hit.reason };
    } catch (e) {
      appendLine(file, { at: new Date().toISOString(), error: String((e && e.message) || e) });
      return next();
    }
  });
}
