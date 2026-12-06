#!/usr/bin/env node
/**
 * 把工作台的引擎定制层装进一个 DSH profile。
 *
 * 定制层 = `profile/cordis.patch.yml`（1 个 agent preset pet）+ `plugins/`（全部零依赖插件，含 QQ 路由会话守卫）
 *        + 壳的 `插件/记忆回响`（会话交接 / 能力边界 / 关键词召回，由 工具\memory-echo.mjs 装）。
 * 它叠加在 `@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-web-app` 之上，不改上游一行。
 *
 * 用法：
 *   node 12-源码照搬\引擎定制\deploy.mjs --home <DSH_HOME> [--profile workbench] [--verify --fork <fork根>]
 *   不带 --home 时读环境变量 DSH_HOME；都不给就报错退出（绝不猜生产目录）。
 *
 * 幂等：重复跑只更新 patch 与插件，profile 的 package.json / cordis.yml 已存在就不动。
 * 覆盖 patch 前先备份成 `cordis.patch.yml.bak-<时间戳>`，手改过也能找回。
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const here = path.dirname(fileURLToPath(import.meta.url))

/** 定制层里的插件目录名；与 preset 里写的 `@workbench/dsh-<名>` 对应。 */
const PLUGINS = ['workbench-persona', 'workbench-tool-policy', 'workbench-memory', 'workbench-capability', 'workbench-market', 'workbench-qq-session-guard']

/** web 模板的两个 bundle；与 `PROFILE_TEMPLATES.web` 一致。 */
const WEB_BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']

/**
 * 解析命令行。
 * @param {string[]} argv
 */
function parseArgs(argv) {
  const out = {
    home: process.env.DSH_HOME ?? '',
    profile: 'workbench',
    fork: '',
    verify: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--home') out.home = argv[i + 1] ?? ''
    else if (a === '--profile') out.profile = argv[i + 1] ?? 'workbench'
    else if (a === '--fork') out.fork = argv[i + 1] ?? ''
    else if (a === '--verify') out.verify = true
    else if (a === '-h' || a === '--help') { out.help = true }
  }
  return out
}

/** 写文件，只在内容不同才落盘（避免无意义地改 mtime）。 */
function writeIfChanged(file, content) {
  try {
    if (fs.readFileSync(file, 'utf8') === content) return false
  } catch { /* 不存在，照常写 */ }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content, 'utf8')
  return true
}

/** 最小 profile 结构，字段照 `dsh --from-default-profile web` 生成的那份。 */
function profileFiles(profileName) {
  return {
    'package.json': `${JSON.stringify({
      name: `dsh-profile-${profileName}`,
      private: true,
      dependencies: {},
      dsh: { profile: { bundles: WEB_BUNDLES } },
    }, null, 2)}\n`,
    'cordis.yml': [
      '# dsh profile root — an empty entry list. The tree is composed as patches:',
      '# each bundle in package.json\'s dsh.profile.bundles, then cordis.patch.yml, then any',
      '# --patch overlays. Edit cordis.patch.yml, not this file.',
      '[]',
      '',
    ].join('\n'),
    'pnpm-workspace.yaml': [
      'packages:',
      '  - .',
      '',
      'nodeLinker: hoisted',
      'autoInstallPeers: false',
      '',
    ].join('\n'),
  }
}

/** 复制一个插件目录（零依赖，整目录覆盖即可）。 */
function copyPlugin(name, target) {
  const src = path.join(here, 'plugins', name)
  if (!fs.existsSync(src)) throw new Error(`定制层缺插件目录：${src}`)
  fs.mkdirSync(target, { recursive: true })
  for (const entry of fs.readdirSync(src)) {
    fs.copyFileSync(path.join(src, entry), path.join(target, entry))
  }
}

/**
 * 主流程。
 * @param {{home: string, profile: string, fork: string, verify: boolean, help?: boolean}} args
 */
function main(args) {
  if (args.help || !args.home) {
    console.log('用法：node deploy.mjs --home <DSH_HOME> [--profile workbench] [--verify --fork <fork根>]')
    if (!args.help) process.exitCode = 2
    return
  }

  // 1. 定位目标 profile
  const dir = path.join(args.home, 'profiles', args.profile)
  const created = !fs.existsSync(dir)
  fs.mkdirSync(dir, { recursive: true })
  console.log(`${created ? '新建' : '复用'} profile：${dir}`)

  // 2. 骨架文件只在缺失时写，不覆盖已有配置
  for (const [name, content] of Object.entries(profileFiles(args.profile))) {
    const file = path.join(dir, name)
    if (fs.existsSync(file)) { console.log(`  跳过 ${name}（已存在）`); continue }
    writeIfChanged(file, content)
    console.log(`  写入 ${name}`)
  }

  // 3. 装定制层插件到 profile 的 node_modules
  const scopeDir = path.join(dir, 'node_modules', '@workbench')
  fs.mkdirSync(scopeDir, { recursive: true })
  for (const name of PLUGINS) {
    copyPlugin(name, path.join(scopeDir, `dsh-${name}`))
    console.log(`  装插件 dsh-${name}`)
  }

  // 4. patch 层：覆盖前先备份
  const srcPatch = path.join(here, 'profile', 'cordis.patch.yml')
  if (!fs.existsSync(srcPatch)) throw new Error(`定制层缺 patch 层：${srcPatch}`)
  const dstPatch = path.join(dir, 'cordis.patch.yml')
  if (fs.existsSync(dstPatch)) {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
    const bak = `${dstPatch}.bak-${stamp}`
    fs.copyFileSync(dstPatch, bak)
    console.log(`  备份旧 patch → ${path.basename(bak)}`)
  }
  fs.copyFileSync(srcPatch, dstPatch)
  console.log('  覆盖 cordis.patch.yml')

  // 4.5 壳的「记忆回响」也要装进同一个 profile，否则切过去会话交接 / 能力边界 / 关键词召回会全丢。
  //     它往同一份 patch 追加自己的块，所以必须排在覆盖之后；幂等，重复跑只改 mode。
  const recallTool = path.join(here, '..', '工具', 'memory-echo.mjs')
  if (fs.existsSync(recallTool)) {
    try {
      const out = execFileSync(process.execPath, [recallTool, '--apply', '--profile', args.profile], {
        cwd: path.join(here, '..'),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, DSH_HOME: args.home },
      })
      const lines = String(out).split(/\r?\n/).filter((l) => l.startsWith('✓'))
      console.log('  装记忆回响：' + lines.join(' · '))
    } catch (e) {
      console.error('  ⚠ 记忆回响没装上（切过去会缺会话交接）：' + String((e && e.stderr) || (e && e.message) || e).slice(0, 200))
    }
  } else {
    console.log('  · 跳过记忆回响（没找到 工具\\memory-echo.mjs）')
  }

  // 4.6 profile 侧的客户端插件：上下文总线 / 聊天档案 / 社交策略 / 回信路由 / 需求工具 / 内容工具 / 工作台按钮。
  //     安装脚本各自幂等，这里按 profile 转调，不在部署里再抄一份复制逻辑；
  //     必须排在覆盖 patch 之后（它们往同一份 patch 追加自己的 insert 块）。
  //     上下文总线自己会把块插到 patch 最前（agent/pre-step 是瀑布，最先注册才最后处理、才收得齐别的插件），
  //     所以它在数组里的位置不影响结果，但漏装就等于三个业务插件退回各发一条 role:user。
  //     ⛔ 2026-12-03：这里原来写的是中文旧文件名（2026-12-01 全仓改名后已不存在），
  //     每个都「没找到 → 跳过」，于是 deploy 覆盖模板 patch 后业务插件全丢、引擎静默不加载
  //     （记忆回响 / 回信路由 / 社交策略 / 聊天档案 / 上下文总线集体失效）。文件名一律用现名。
  for (const name of ['context-bus', 'chat-archive', 'social-strategy', 'reply-route', 'requirement-tools', 'content-tools', 'workbench-rail', 'auto-speak']) {
    const tool = path.join(here, '..', '工具', `${name}.mjs`)
    if (!fs.existsSync(tool)) {
      console.error(`  ⚠ 缺 工具\\${name}.mjs —— 该插件不会装上（patch 会被覆盖成模板，别跳过）`)
      process.exitCode = 1
      continue
    }
    try {
      const out = execFileSync(process.execPath, [tool, '--apply', '--profile', args.profile], {
        cwd: path.join(here, '..'),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, DSH_HOME: args.home },
      })
      const lines = String(out).split(/\r?\n/).filter((l) => l.startsWith('✓'))
      console.log(`  装${name}：` + lines.join(' · '))
    } catch (e) {
      console.error(`  ⚠ ${name}没装上：` + String((e && e.stderr) || (e && e.message) || e).slice(0, 200))
      process.exitCode = 1
    }
  }

  // 4.7 落盘自证：上面每一段都必须真的出现在覆盖后的 patch 里，缺一段当场失败。
  //     覆盖是整文件替换，任何一段没补回来，引擎启动时都只是「少挂一个插件」，不报错 ——
  //     2026-12-03 就是这样静默丢掉了八个段。部署结束前数一遍，别等用户发现记忆不注入。
  const mustHave = [
    'context-bus', 'memory-recall', 'chat-archive', 'social-policy',
    'reply-router', 'requirements-ledger', 'life-content', 'workbench-rail',
    'self-talk', 'ui-settings-general', 'workbench-qq-session-guard',
  ]
  const patchNow = fs.readFileSync(dstPatch, 'utf8')
  const missing = mustHave.filter((id) => !new RegExp(`^\\s*- id: ${id}$`, 'm').test(patchNow))
  if (missing.length) {
    console.error(`  ✗ patch 缺段：${missing.join(' / ')}（覆盖后没补回来，引擎会静默不加载）`)
    process.exitCode = 1
  } else {
    console.log(`  ✓ patch 自证：${mustHave.length} 段插件全在`)
  }

  // 5. 可选：跑一次 dump-config 确认组合无错
  if (args.verify) {
    if (!args.fork) throw new Error('--verify 需要 --fork <fork 仓库根>')
    console.log('\n=== dump-config 校验 ===')
    const out = execFileSync(process.execPath, [
      '--import', 'tsx/esm', path.join(args.fork, 'apps/cli/src/bin.ts'),
      '--profile', args.profile, '--dump-config',
    ], { cwd: args.fork, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DSH_HOME: args.home } })
    const presets = [...out.matchAll(/- id: preset-([a-z-]+)/g)].map((m) => m[1])
    console.log(`  组合里的 preset：${presets.join(', ')}`)
    const mine = ['pet']
    const missing = mine.filter((id) => !presets.includes(id))
    if (missing.length) { console.error(`  缺 preset：${missing.join(', ')}`); process.exitCode = 1 }
    else console.log('  唯一 agent preset pet 已就位')
  }

  console.log('\n下一步：')
  console.log(`  DSH_HOME=${args.home}`)
  console.log(`  ${args.fork ? `node --import tsx/esm ${path.join(args.fork, 'apps/cli/src/bin.ts')}` : 'dsh'} --profile ${args.profile} --port <端口>`)
}

main(parseArgs(process.argv.slice(2)))
