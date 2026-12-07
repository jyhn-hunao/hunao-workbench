// 场景记忆：检查 / 索引派生 / 分条条目三组命令（从 scene-memory.mjs 按自洽边界搬出）。
// 所有外部依赖由 createParts 的 ctx 注入；本文件不持有工作区路径常量。
export function createParts(ctx) {
  const {
    fs, path, spawnSync, withLock, classifyMemory,
    MEMROOT, SCENE_REG, WORKBENCH_ROOT, __HERE, GUI, INDEX_LOCK, EXCEPTION_FILE,
    PROFILE_NAME, PERSONA_KINDS, KINDS, KIND_SIZE, KIND_BULK, KIND_OLD_DAYS, TAG_BAD_RE, DISTILL_DIR,
    readIdentity, writeIdentityCard, writePortrait, sha, stamp, exceptionOf, sceneOf, findSceneDir,
    profileOf, readPending, readProjects, dayStr, sectionOf, bulletsOf, bulletsOfFile, metaOfBullet,
    slugOf, titleOf, fmOfText, distinctOfText, evidenceOf, verifyEvidence, kindFiles, entryFilesOf,
    entryKindsOf, indexAdd, renderPointerSec, sourcesOfDistill, cmdCheckException, argv, val, flagOn,
  } = ctx
function cmdCheckOa() {
  const dir = '<盘根>:\\工作\\工程文件\\<客户>教育oa\\项目信息'
  const problems = []
  const ok = []
  for (const f of ['README.md', '31_会话接手锚点.md', '项目记忆-langchen-oa.md']) {
    if (fs.existsSync(path.join(dir, f))) ok.push(f)
    else problems.push('缺文件 ' + f)
  }
  const anchorPath = path.join(dir, '31_会话接手锚点.md')
  const anchor = fs.existsSync(anchorPath) ? fs.readFileSync(anchorPath, 'utf8') : ''
  if (!anchor) {
    problems.push('31_会话接手锚点.md 读不到')
  } else {
    const h = anchor.search(/^## (?:§〇|〇、)/m)
    if (h < 0) {
      problems.push('31 里没有 §〇/〇、当前交接 段')
    } else {
      const rest = anchor.slice(h)
      const next = rest.indexOf('\n## ', 5)
      const sec = next >= 0 ? rest.slice(0, next) : rest
      const bytes = Buffer.byteLength(sec)
      if (bytes > 4096) problems.push('§〇 超 4 KB（' + bytes + ' B）')
      else ok.push('§〇 ' + bytes + ' B')
    }
    const ci = anchor.search(/^## 核心职责/m)
    if (ci < 0) problems.push('31 里没有 ## 核心职责')
    else {
      const rest = anchor.slice(ci)
      const next = rest.indexOf('\n## ', 5)
      const sec = next >= 0 ? rest.slice(0, next) : rest
      const n = (sec.match(/^- /gm) || []).length
      if (n < 3) problems.push('核心职责只有 ' + n + ' 条（至少 3 条）')
      else ok.push('核心职责 ' + n + ' 条')
    }
  }
  try {
    const pj = JSON.parse(fs.readFileSync(path.join(MEMROOT, '_共享记忆', '项目.json'), 'utf8'))
    const p = (pj.projects || []).find((x) => x.id === 'langchen-oa')
    const want = path.join(dir, '项目记忆-langchen-oa.md')
    if (!p) problems.push('项目.json 里没有 langchen-oa')
    else if (path.resolve(p.memory || '') !== path.resolve(want)) problems.push('项目.json memory 没指向 OA 项目记忆')
    else ok.push('项目.json 路由一致')
  } catch (e) {
    problems.push('项目.json 读不到：' + e.message)
  }
  console.log(`\n<客户> OA（oa-ops）：${problems.length ? '✗' : '✓'} OA 例外（E 盘自有布局）`)
  for (const s of ok) console.log('  ✓ ' + s)
  for (const s of problems) console.log('  ✗ ' + s)
  return problems.length ? 1 : 0
}

// 场景目录下「应该进索引」的 .md：递归收，排除 `_` 元文件（`_待办.md` 例外）、面板交接卡和点开头文件。
// 收哪些子目录随场景类型变（人格有 日记/对话，生活有 内容…），所以不再写死 KINDS。
function sceneMdFiles(dir) {
  const files = []
  ;(function walk(base, rel) {
    for (const f of fs.readdirSync(base)) {
      if (f.startsWith('.')) continue
      if (f.startsWith('_') && f !== '_待办.md') continue
      const p = path.join(base, f)
      let st; try { st = fs.statSync(p) } catch { continue }
      if (st.isDirectory()) {
        // 面板交接 / 开口 都是独立日志（各自带 _索引.md 或 _索引.json），不进场景索引
        if (f === '面板交接' || f === '开口') continue
        walk(p, rel ? rel + '\\' + f : f)
        continue
      }
      if ((rel || f === '_待办.md') && f.endsWith('.md')) files.push(rel ? rel + '\\' + f : f)
    }
  })(dir, '')
  return files
}

function indexEntryExists(dir, p, files) {
  if (!p) return true
  if (path.isAbsolute(p)) return fs.existsSync(p)     // 派生条目指向 data\*.json，按绝对路径验
  if (p.startsWith('面板交接\\')) return fs.existsSync(path.join(dir, p))
  return files.includes(p)
}

function indexMismatch(dir) {
  const idxPath = path.join(dir, '_索引.json')
  if (!fs.existsSync(idxPath)) return '缺失'
  let rows = []
  try { rows = (JSON.parse(fs.readFileSync(idxPath, 'utf8')).entries || []) } catch { return '解析失败' }
  const files = sceneMdFiles(dir)
  const have = new Set(rows.map((r) => String(r.path || '')))
  const missing = files.filter((f) => !have.has(f))
  const gone = rows.map((r) => String(r.path || '')).filter((p) => p && !indexEntryExists(dir, p, files))
  if (missing.length) return '缺 ' + missing.length + ' 个文件'
  if (gone.length) return '有 ' + gone.length + ' 个已不存在文件'
  return ''
}

function cmdCheck(name) {
  const dir = path.join(MEMROOT, name)
  // 例外场景（清单见 场景记忆-例外.json）：没有标准目录时给明确状态，**不再 ENOENT 抛错**
  if (!fs.existsSync(dir)) {
    const ex = exceptionOf(name) || exceptionOf((sceneOf(name) || {}).id)
    if (ex) return cmdCheckException(name, ex)
    console.log(`\n${name}：✗ 没有这个场景目录（${dir}）；若不是例外场景就先 init，若是就登记到 ${EXCEPTION_FILE}`)
    return 1
  }
  const scene = sceneOf(name)
  const ident = scene ? readIdentity().get(scene.id) : null
  const problems = []
  const warns = []
  const ok = []
  // 会话库与场景记忆同级：MEMROOT = <dshHome>\场景记忆 ⇒ 会话在 <dshHome>\sessions
  //（2026-11-12 修：原来多拼了一层 '.dsh'，拼成 <dshHome>\.dsh\.dsh\sessions，5 个场景全报「会话文件不在库」假告警）
  const SESS = path.join(MEMROOT, '..', 'sessions')
  // 身份卡 / 场景画像是派生文件：缺了就先自动重建，别让「少一个生成物」在运行中途变成红。
  //   只在定位卡本身存在时重建（卡没了盖不出指纹，仍按 ✗ 报）。
  if (ident && ident.card && fs.existsSync(ident.card)) {
    const idCardPath = path.join(dir, '身份卡.md')
    const portraitPath = path.join(dir, '场景画像.md')
    if (!fs.existsSync(idCardPath) || !fs.existsSync(portraitPath)) {
      try {
        writeIdentityCard(dir, scene.id, ident, scene)
        writePortrait(dir, scene.id, scene, ident)
        warns.push('身份卡/场景画像缺失 → 已自动重建')
      } catch (e) {
        problems.push('身份卡/场景画像自动重建失败：' + ((e && e.message) || e))
      }
    }
  }
  for (const f of ['场景私有记忆.md', '身份卡.md', '场景画像.md', '_文件索引.md']) {
    if (fs.existsSync(path.join(dir, f))) ok.push(f); else problems.push('缺文件 ' + f)
  }
  for (const d of ['项目记忆', '归档']) {
    if (fs.existsSync(path.join(dir, d))) ok.push(d + '\\'); else problems.push('缺目录 ' + d + '\\')
  }
  if (ident && ident.card) {
    const idCardPath = path.join(dir, '身份卡.md')
    // 2026-11-24：卡是场景在改，指纹不能再留给人工 stamp —— 检查时发现过期就自动重盖章，
    //   只留一条 ⚠（不阻断 check / 体检 / 发布前检查）。卡真丢了才报 ✗，不拿自动盖章掩盖缺文件。
    if (fs.existsSync(idCardPath) && fs.existsSync(ident.card)) {
      const card = fs.readFileSync(idCardPath, 'utf8')
      const fp = (card.match(/卡指纹`\s*`?sha256:([0-9a-f]+)/) || card.match(/sha256:([0-9a-f]{8,64})/) || [])[1]
      const realFull = sha(ident.card)
      if (!fp || !realFull.startsWith(fp)) {
        try {
          writeIdentityCard(dir, scene.id, ident, scene)
          writePortrait(dir, scene.id, scene, ident)
          warns.push('卡指纹过期（卡已改）→ 已自动重盖章 ' + (fp || '(缺)') + '…→' + realFull.slice(0, 12) + '…；请确认已重读定位卡')
          const fresh = fs.readFileSync(idCardPath, 'utf8')
          const freshFp = (fresh.match(/卡指纹`\s*`?sha256:([0-9a-f]+)/) || fresh.match(/sha256:([0-9a-f]{8,64})/) || [])[1]
          if (freshFp && sha(ident.card).startsWith(freshFp)) ok.push('卡指纹一致（自动重盖章）')
          else problems.push('自动重盖章后卡指纹仍不一致')
        } catch (e) {
          problems.push('卡指纹过期，自动重盖章失败：' + ((e && e.message) || e))
        }
      } else ok.push('卡指纹一致')
    } else {
      problems.push('身份卡或定位卡不存在，无法校验/自动重盖章')
    }
  } else problems.push('身份索引里没有这张场景卡')
  // 会话必须绑定到场景（2026-10-27 卡07 决定）
  // 2026-12-03：场景可以**故意不挂 AI 面板**（自我复盘 = 预览 / 库 / 网页版三块）。
  //   这时身份索引那一行照样要留（认场景卡 / 盖指纹用），但不再要求会话绑定；
  //   面板 / 会话列写 `—` 是合法状态，不是缺失。
  if (scene && ident) {
    const panelSessions = (scene.panels || []).filter((p) => p && p.sessionId).map((p) => p.sessionId)
    const harness = (scene.panels || []).filter((p) => p && p.type === 'harness')
    if (!harness.length) {
      ok.push('没有 AI 会话面板（设计如此：不要求会话绑定）')
    } else if (!panelSessions.includes(ident.sessionId)) {
      problems.push('会话未绑定场景 json（身份索引 ' + ident.sessionId + '，json 面板 ' + (panelSessions.join(',') || '无') + '）')
    } else {
      ok.push('会话已绑定场景')
      let found = false
      if (fs.existsSync(SESS)) {
        for (const ws of fs.readdirSync(SESS)) {
          if (fs.existsSync(path.join(SESS, ws, ident.sessionId, 'session.v4.jsonl.zstd')) || fs.existsSync(path.join(SESS, ws, ident.sessionId, 'session.v3.jsonl.zstd'))) { found = true; break }
        }
      }
      if (!found) warns.push('会话文件不在库（可能刚归档/换会话未回填）')
    }
  }
  const mainPath = path.join(dir, '场景私有记忆.md')
  if (!fs.existsSync(mainPath)) { console.log('\n' + name + '：✗ 缺 场景私有记忆.md（跑 init）'); return 1 }
  const main = fs.readFileSync(mainPath, 'utf8')
  // 兼容副本必须是硬链接（2026-11-12 加）：独立副本会被当「冲突副本」反复归档，也会读到过期内容
  {
    const legacy = path.join(dir, name + '场景私有记忆.md')
    if (fs.existsSync(legacy) && fs.statSync(legacy).ino !== fs.statSync(mainPath).ino) {
      problems.push('兼容副本 ' + name + '场景私有记忆.md 不是硬链接（是独立副本，会重复产冲突副本）：跑 init 收敛')
    }
  }
  // 核心职责块（2026-10-27 宿主定：私有记忆必须包含核心职责）
  {
    const i = main.search(/^## 核心职责/m)
    if (i < 0) problems.push('缺「## 核心职责」块（私有记忆必填）')
    else {
      const rest = main.slice(i)
      const next = rest.indexOf('\n## ', 5)
      const sec = next >= 0 ? rest.slice(0, next) : rest
      const n = (sec.match(/^- /gm) || []).length
      if (n < 3) problems.push('核心职责只有 ' + n + ' 条（至少 3 条）')
      else ok.push('核心职责 ' + n + ' 条')
    }
  }
  // 2026-11-20（人格场景确认 §〇 只留当前项目）：结构闸只要求「当前项目」一节；
  //   上次交接 / 变更日志 / 下一步 / 全貌 都可选，缺了不补、不告警——完整交接在面板交接文件与归档里。
  //   其他场景仍可保留旧结构，check 不强制删。
  const m0 = main.match(/^## (?:§〇|〇、|§0)[^\n]*$/m)
  const sec0Start = m0 ? m0.index : -1
  const sec0Stop = (() => { if (sec0Start < 0) return -1; const n = main.indexOf('\n## ', sec0Start + 4); return n < 0 ? main.length : n })()
  const sec0Text = sec0Start >= 0 ? main.slice(sec0Start, sec0Stop) : ''
  if (sec0Text && !/^###[^\n]*当前项目/m.test(sec0Text)) {
    problems.push('§〇 缺「当前项目」小节：期望 §〇 里有任意一行 `###` 标题含「当前项目」（如 `### 当前项目`）')
  }
  // 内容告警：项目表不能空（只告警不阻断）
  {
    const segBy = (re) => {
      const m = sec0Text.match(re)
      if (!m) return ''
      const i2 = m.index
      const e2 = sec0Text.indexOf('\n### ', i2 + m[0].length)
      return sec0Text.slice(i2, e2 > i2 ? e2 : sec0Text.length)
    }
    const seg2 = segBy(/^###[^\n]*当前项目/m)
    const rows = seg2.split(/\r?\n/).filter((l) => l.trim().startsWith('|') && !/^\|\s*-/.test(l.trim()))
    if (rows.length <= 1) warns.push('当前项目表是空的（没项目要写“无”）')
  }
  // §〇 区段：从 '## §〇' 到下一个二级标题（不假设下一个一定叫 §一）
  const mNew = main.match(/^## §〇[^\n]*$/m)
  const mOld = main.match(/^## 〇、当前交接[^\n]*$/m)
  let h0 = mNew ? mNew.index : (mOld ? mOld.index : -1)
  const oldH0 = mOld ? mOld.index : -1
  const hasNew = !!mNew, hasOld = !!mOld
  let secEnd = main.length
  if (h0 >= 0) {
    const nxt = main.indexOf('\n## ', h0 + 5)
    if (nxt > h0) secEnd = nxt
  }
  const sec0Bytes = h0 >= 0 ? Buffer.byteLength(main.slice(h0, secEnd)) : 0
  // 2026-10-27 L2：新旧 §0 头/空骨架/项目表
  if (h0 < 0) problems.push('缺 §〇 交接头（## §〇 或旧 ## 〇、当前交接 都没有）')
  else {
    if (hasOld && !hasNew) warns.push('用的是旧 §0 头（## 〇、当前交接），建议改为 ## §〇 当前交接')
    if (hasOld && hasNew) warns.push('新旧两个 §0 头并存（旧头内容需并入/归档）')
    const seg0 = main.slice(h0, secEnd)
    let pmCount = 0
    try { const pm = path.join(dir, '项目记忆'); pmCount = fs.existsSync(pm) ? fs.readdirSync(pm).filter((x) => x.endsWith('.md')).length : 0 } catch {}
    if (pmCount > 0 && /\|\s*（暂无）\s*\|/.test(seg0)) warns.push('当前项目表写“暂无”，但项目记忆有 ' + pmCount + ' 份（表需更新）')
  }
  // 项目记忆隔离（2026-11-10）：一个项目一份，必须有业务区（领域 / 数据来源）；
  // 场景私有记忆只放跨项目规矩——里面出现项目名就等于业务知识串到了共享区（只告警，不阻断）
  // 2026-11-11（记忆改造 P1）：项目记忆改成「薄卡 + memory\ 正文」后，薄卡只放指针、正文在 memory\，
  // 业务区校验交给 memory.mjs check；薄卡自身不再要求「领域 / 数据来源」标题，否则两套校验互相打架。
  {
    const pmDir = path.join(dir, '项目记忆')
    const pmFiles = fs.existsSync(pmDir) ? fs.readdirSync(pmDir).filter((x) => x.endsWith('.md')) : []
    for (const f of pmFiles) {
      const body = fs.readFileSync(path.join(pmDir, f), 'utf8')
      const thinCard = body.includes('记忆薄卡')
      if (thinCard) {
        if (!body.includes('MEMORY_INDEX.md')) problems.push('项目薄卡 ' + f + ' 没有指向 memory\\MEMORY_INDEX.md')
        continue
      }
      if (!/^#{1,4}[^\n]*领域/m.test(body)) problems.push('项目记忆 ' + f + ' 缺「领域」小节（业务域 / 术语 / 边界）')
      if (!/^#{1,4}[^\n]*数据来源/m.test(body)) problems.push('项目记忆 ' + f + ' 缺「数据来源」小节（数据从哪来、谁维护、哪些字段脏）')
    }
    if (pmFiles.length) ok.push('项目记忆 ' + pmFiles.length + ' 份（含业务区）')
    const names = pmFiles.map((f) => f.replace(/\.md$/, '')).filter(Boolean)
    // 2026-11-12（改判据）：只查「本来就不该出现项目名」的小节——核心职责 / §一 职责边界 / §二 现状接口。
    //   §五 决策与坑是只追加的历史（不许改），§八 项目索引本来就该列项目——扫它们只会留下永远消不掉的告警，
    //   告警一多就没人看，等于把真泄漏也一起忽略了。
    const SKIP_SEC = /(?:§〇|当前交接|五|坑|决策|项目索引|通知)/
    let skipSec = false
    const shared = main.split(/\r?\n/).map((l) => {
      if (/^## /.test(l)) skipSec = SKIP_SEC.test(l)
      return skipSec ? '' : l
    }).join('\n')
    const leaked = names.filter((n) => shared.includes(n))
    if (leaked.length) warns.push('场景私有记忆里出现项目名（' + leaked.join('、') + '）：业务知识应写 项目记忆\\<项目>.md，这里只放跨项目规矩')
  }

  // 2026-12-07：人格场景的 记忆\ 不许放项目知识（写入口已自动改投，这里兜手工编辑 / 历史漏网）。
  //   判据与写入口同一套：命中登记项目 + 技术信号；标了 scope: personal 的个人事实跳过。
  if (profileOf(name) === 'persona') {
    let leakedN = 0
    for (const kind of ['记忆', '决策', '坑']) {
      for (const ent of entryFilesOf(dir, kind)) {
        const baseName = ent.file.split('\\').pop()
        if (/^_/.test(baseName)) continue   // _索引 / _近期 这类派生文件不扫
        const abs = path.join(dir, kind, ent.file)
        let txt = ''
        try { txt = fs.readFileSync(abs, 'utf8') } catch { continue }
        if (/^scope:\s*personal\s*$/m.test(txt)) continue
        const c = classifyMemory({ title: titleOf(abs), body: txt, memRoot: MEMROOT })
        if (c.target === 'project') {
          leakedN += 1
          problems.push('人格记忆里有 ' + c.project.name + ' 的项目知识：' + kind + '\\' + ent.file
            + ' ⇒ 用 memory.mjs 写 --project "' + c.project.root + '" --类 ' + c.category + ' 迁走；确认是个人事实就加 scope: personal')
        }
      }
    }
    if (leakedN) warns.push('人格记忆里 ' + leakedN + ' 条项目知识（写入口 2026-12-07 起已自动改投，存量按上面路径迁）')
  }
  if (sec0Bytes > 4096) problems.push('§〇 ' + sec0Bytes + ' B 超 4 KB（红线 4096）')
  const mainBytes = Buffer.byteLength(main)
  // 2026-11-13（用户问「文件越来越大怎么办」）：主文件红线从 warn 升级成 ✗，>12 KB 提前提醒该拆。
  //   只告警不阻断等于看着它长大——这正是 §五 长到 18 KB 的原因。
  if (mainBytes > 25600) problems.push('主文件 ' + (mainBytes / 1024).toFixed(1) + ' KB 超 25 KB 红线（跑 拆 --场景 ' + name + '，把 §五 搬成 决策\\/坑\\ 分条）')
  else if (mainBytes > 12288) warns.push('主文件 ' + (mainBytes / 1024).toFixed(1) + ' KB（>12 KB 该拆了：先跑 拆 --场景 ' + name + ' --dry 看清单）')
  // §五 不许再攒正文（2026-11-13）：拆过的场景只要 §五 里又出现「日期开头的正条目」就是巨石复发。
  //   这条比 25 KB 红线早得多——追加 5 条才 3 KB，等到 25 KB 已经晚了。指针行（`… → 决策\x.md`）不算。
  {
    const splitDone = KINDS.some((k) => fs.existsSync(path.join(dir, k)))
    const sec5 = sectionOf(main, '五|坑与决策')
    const inline = sec5 ? sec5.body.split(/\r?\n/).filter((l) => /^- ?\d{4}-\d{2}-\d{2}/.test(l) && !l.includes(' → ')).length : 0
    if (splitDone && inline) problems.push('§五 里还有 ' + inline + ' 条正文（本场景已分条）：新条目用 写 --场景 ' + name + ' --类 决策|坑 --标题 "…"，存量用 拆')
  }
  // 分条红线（2026-11-13）：一条一个文件——单篇 >2 KB 说明又在往里写过程；evidence 逐条复核
  {
    let n = 0
    let longTagN = 0
    for (const k of KINDS) {
      const sub = path.join(dir, k)
      if (!fs.existsSync(sub)) continue
      const files = fs.readdirSync(sub).filter((f) => f.endsWith('.md'))
      n += files.length
      for (const f of files) {
        const p = path.join(sub, f)
        const b = fs.statSync(p).size
        const txt = fs.readFileSync(p, 'utf8')
        if (b > KIND_SIZE) problems.push('单篇 ' + k + '\\' + f + ' ' + b + ' B 超 2 KB（一条一个文件：只留结论，过程进 归档\\）')
        const bad = evidenceOf(txt).map((ref) => [ref, verifyEvidence(ref)]).filter((x) => x[1])
        bad.forEach((x) => problems.push('证据失效 ' + k + '\\' + f + ' → ' + x[0] + '（' + x[1] + '）'))
        longTagN += tagsOf(txt).filter((t) => t.length > 12 || TAG_BAD_RE.test(t)).length
      }
      if (files.length > KIND_BULK) warns.push(k + '\\ 有 ' + files.length + ' 篇（>' + KIND_BULK + '：跑 整理 --days ' + KIND_OLD_DAYS + ' 把旧条目搬 归档\\）')
    }
    if (n) ok.push('分条 ' + n + ' 篇')
    // 标签整句：联想层会把这些词当主题词连边，越连越糊（用户 2026-11-13 要求防「词像义不同」）
    if (longTagN) warns.push('标签像整句/超长 ' + longTagN + ' 处：收敛成 ≤12 字的主题词（新写入已被 写 拦住）')
  }
  // 2026-11-24：索引也是派生文件，不再靠人记得跑 `索引` —— check 发现缺失/过期就先自动重建，
  //   再按重建后的结果验；只留一条 ⚠，不阻断 check / 体检 / 发布前检查。
  {
    const why = indexMismatch(dir)
    if (why) {
      try {
        const rc = cmdIndex(name, true)
        if (rc === 0) warns.push('_索引.json ' + why + ' → 已自动重建')
        else problems.push('_索引.json ' + why + '，自动重建失败')
      } catch (e) {
        problems.push('_索引.json ' + why + '，自动重建失败：' + ((e && e.message) || e))
      }
    }
  }
  // 索引与文件一致（2026-11-14）：派生索引过期/损坏，以前靠"写/沉淀会顺手重建"的纪律兜底，现在直接查
  {
    const idxPath = path.join(dir, '_索引.json')
    if (!fs.existsSync(idxPath)) problems.push('缺 _索引.json（跑 索引 --场景 ' + name + '）')
    else {
      let rows = []
      try { rows = (JSON.parse(fs.readFileSync(idxPath, 'utf8')).entries || []) } catch { problems.push('_索引.json 解析失败：跑 索引 --场景 ' + name) }
      // 索引收哪些目录会随场景类型变（人格含 日记/对话，生活含 内容，项目含 面板交接…），
      //   所以这里按「场景目录下真实存在的 .md」对账，而不是写死 KINDS；
      //   `_` 开头的是索引/定位卡这类元文件，本来就不进索引，两边一起排除。
      const files = sceneMdFiles(dir);
      const have = new Set(rows.map((r) => String(r.path || '')))
      const missing = files.filter((f) => !have.has(f))
      const gone = rows.map((r) => String(r.path || '')).filter((p) => p && !indexEntryExists(dir, p, files))
      if (missing.length) problems.push('索引缺 ' + missing.length + ' 个文件（' + missing.slice(0, 3).join('、') + '…）：跑 索引 --场景 ' + name)
      if (gone.length) problems.push('索引有 ' + gone.length + ' 个已不存在文件（' + gone.slice(0, 3).join('、') + '…）：跑 索引 --场景 ' + name)
    }
  }
  // 定论断链 + 定论证据（2026-11-14）：整理/删源都会让定论的 sources 悬空；证据失效说明来源条目变了，以前都没人查
  {
    const disDir = path.join(dir, DISTILL_DIR)
    if (fs.existsSync(disDir)) {
      for (const f of fs.readdirSync(disDir).filter((x) => x.endsWith('.md'))) {
        const dp = path.join(disDir, f)
        const txt = fs.readFileSync(dp, 'utf8')
        for (const ref of evidenceOf(txt)) {
          const why = verifyEvidence(ref)
          if (why) problems.push('定论证据失效 ' + DISTILL_DIR + '\\' + f + ' → ' + ref.slice(0, 50) + '…（' + why + '；跑 沉淀 --场景 ' + name + ' --force 重算）')
        }
        for (const s of sourcesOfDistill(dp)) {
          if (fs.existsSync(path.join(dir, s.replace(/\//g, path.sep)))) continue
          if (fs.existsSync(path.join(dir, '归档', path.basename(s)))) problems.push('定论 ' + f + ' 的来源已进归档（' + s + '）：把条目搬回，或 沉淀 --force 重算')
          else problems.push('定论 ' + f + ' 的来源不存在（' + s + '）：来源已丢，跑 沉淀 --force 重算')
        }
      }
    }
  }
  // 取代/过期/回链（2026-11-14）：写 现在能写这三个字段，check 就得能验它们不悬空
  {
    const regIds = readSceneReg().scenes.map((s) => String(s.id || '')).filter(Boolean)
    for (const k of KINDS) for (const f of kindFiles(dir, k)) {
      const fm = fmOfText(fs.readFileSync(path.join(dir, k, f), 'utf8'))
      const sup = ((fm.match(/^supersedes:[ \t]*([^\r\n]+)/m) || [])[1] || '').trim()
      if (sup && !fs.existsSync(path.join(MEMROOT, sup.replace(/\//g, path.sep)))) problems.push(k + '\\' + f + ' 的 supersedes 指向不存在：' + sup)
      const exp = ((fm.match(/^expires:[ \t]*(\d{4}-\d{2}-\d{2})/m) || [])[1] || '')
      if (exp && exp < dayStr()) warns.push(k + '\\' + f + ' 已过期（expires ' + exp + '）：临时约定该收尾了，删掉或延长')
      const ci = ((fm.match(/^consolidated_into:[ \t]*([^\r\n]+)/m) || [])[1] || '').trim()
      if (ci && !fs.existsSync(path.join(dir, ci.replace(/\//g, path.sep)))) problems.push(k + '\\' + f + ' 的 consolidated_into 指向不存在（定论被删/改名？）：' + ci)
      const rel = ((fm.match(/^relate:[ \t]*\[?([^\]\r\n]*)\]?$/m) || [])[1] || '').split(/[,，]/).map((s) => s.trim()).filter(Boolean)
      const bad = rel.filter((r) => !regIds.includes(r))
      if (bad.length) warns.push(k + '\\' + f + ' 的 relate 指向未知场景 id（' + bad.join('、') + '）：先 索引 --all 让场景进目录')
    }
  }
  // 同证据不同条目（2026-11-14）：两条都活、证据指向同一处、结论却是两条 ⇒ 可能一条旧一条新/一条对一条错，去 冲突.md 裁决
  {
    const byEv = new Map()
    for (const k of KINDS) for (const f of kindFiles(dir, k)) {
      const txt = fs.readFileSync(path.join(dir, k, f), 'utf8')
      for (const ref of evidenceOf(txt)) {
        if (!byEv.has(ref)) byEv.set(ref, [])
        byEv.get(ref).push(k + '\\' + f)
      }
    }
    const dup = [...byEv.entries()].filter(([, v]) => new Set(v).size >= 2)
    if (dup.length) warns.push('同证据不同条目 ' + dup.length + ' 组（如 ' + dup[0][1].join(' 与 ') + ' 都引 ' + dup[0][0].slice(0, 40) + '…）：可能结论矛盾，去 _共享记忆\\冲突.md 裁决')
  }
  // 项目薄卡 ↔ 项目根 memory 对账（2026-11-14）：薄卡说"正文在 memory\"，项目根却没建过 ⇒ 指针空转
  {
    const pmDir = path.join(dir, '项目记忆')
    const projByName = new Map(readProjects().map((p) => [String(p.name || ''), p]))
    for (const f of fs.existsSync(pmDir) ? fs.readdirSync(pmDir).filter((x) => x.endsWith('.md')) : []) {
      const nm = f.replace(/\.md$/, '')
      const p = projByName.get(nm)
      if (!p) { warns.push('项目薄卡 ' + f + ' 没在 _共享记忆\\项目.json 登记（薄卡成孤岛）'); continue }
      const root = p.memoryRoot
      if (!root) { warns.push('项目 ' + nm + ' 在 项目.json 里没登记 memoryRoot：补上才能对账'); continue }
      if (!fs.existsSync(path.join(root, 'memory'))) warns.push('项目 ' + nm + ' 的项目根没有 memory\\ 目录：跑 memory.mjs init --project "' + root + '"')
      else if (!fs.existsSync(p.memoryIndex || path.join(root, 'memory', '_索引.json'))) warns.push('项目 ' + nm + ' 缺 memory 索引：跑 memory.mjs index --project "' + root + '"')
    }
  }
  // 待确认队列：不确定的东西不许无限期挂着
  {
    const blocks = readPending(dir)
    if (blocks.length) {
      warns.push('待确认 ' + blocks.length + ' 条（用户点头后 确认 --序号 N 转正）')
      const stale = blocks.filter((b) => b.date && (Date.now() - Date.parse(b.date)) > 7 * 86400000)
      if (stale.length) warns.push('待确认有 ' + stale.length + ' 条超 7 天：别让不确定的记忆烂在队列里，当轮就问用户')
    }
  }
  console.log(`\n${name}：${problems.length ? '✗ ' + problems.length + ' 个问题' : '✓ 全部通过'}（§〇 ${sec0Bytes} B${warns.length ? ' · ⚠ ' + warns.length : ''}）`)
  problems.forEach((p) => console.log('   ✗ ' + p))
  warns.forEach((p) => console.log('   ⚠ ' + p))
  return problems.length ? 1 : 0
}


/* --------------------------------------------------- 索引（神经元的数据面：分条记忆的机器可读清单） */
//  2026-11-13：神经元要按「标签/证据」连联想边，就得有机器可读的索引；
//  正文仍是唯一真源，`_索引.json` 只是**可再生产物**（删了重跑一条命令就回来）。

/** frontmatter 的 tags：数组块与同行逗号两种写法都认 */
function tagsOf(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!m) return []
  const fm = m[1]
  const block = fm.match(/^tags:\r?\n((?:[ \t]*-[^\r\n]*\r?\n?)+)/m)
  if (block) {
    return block[1].split(/\r?\n/)
      .map((s) => s.replace(/^[ \t]*-[ \t]*/, '').replace(/^["']|["']$/g, '').trim())
      .filter(Boolean)
  }
  const one = fm.match(/^tags:[ \t]*\[?([^\]\r\n]+)\]?$/m)
  return one ? one[1].split(/[,，]/).map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean) : []
}

/** 展示用标题：落盘时把空格/顿号清洗成了 `-`，展示时把连字符还原成空格（日期里的 `-` 保留） */
function displayTitleOf(title) {
  return String(title || '')
    .replace(/[-—－]/g, (m, i, s) => {
      const prev = s.charAt(i - 1), next = s.charAt(i + 1)
      if (/\d/.test(prev) && /\d/.test(next)) return m      // 2026-11-17 这种别拆
      return ' '
    })
    .replace(/\s+/g, ' ')
    .trim()
}

/** 日期兜底：frontmatter → 文件名 YYYY-MM-DD（开头或中间）→ 文件名 YYYYMMDD（归档快照那种） */
function dateOf(file, fm) {
  const d = ((fm.match(/^date:[ \t]*(\d{4}-\d{2}-\d{2})/m) || [])[1]) || ''
  if (d) return d
  const base = path.basename(file)
  const m1 = base.match(/^(\d{4}-\d{2}-\d{2})/)
  if (m1) return m1[1]
  const m2 = base.match(/(\d{4}-\d{2}-\d{2})/)
  if (m2) return m2[1]
  const m3 = base.match(/(\d{4})(\d{2})(\d{2})/)
  return m3 ? `${m3[1]}-${m3[2]}-${m3[3]}` : ''
}

/** 一句话摘要：`## 要点` 首条 → 正文首条列表 → frontmatter description → 正文首句（≤80 字）
 *  跳过「（无）」「- [ ]」这类占位行，免得周记的摘要是三个（无） */
function summaryOf(text) {
  const fm = fmOfText(text)
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
  const noise = (s) => /^[（(]?\s*(无|空|待补)\s*[）)]?$/.test(String(s || '').trim())
  const bullets = []
  const collect = (s) => {
    s.split(/\r?\n/).forEach((l) => {
      const m = l.match(/^[-*][ \t]+(.+)/)
      if (!m) return
      const v = m[1].trim()
      if (/^\[[ xX]?\]/.test(v) || noise(v)) return
      bullets.push(v)
    })
    return bullets
  }
  const sec = body.match(/##[ \t]*要点\r?\n([\s\S]*?)(?=\r?\n##[ \t]|\r?\n#\s|$)/)
  if (sec) collect(sec[1])
  else collect(body)
  const desc = (fm.match(/^description:[ \t]*(.+)$/m) || [])[1]
  if (bullets.length) return bullets[0].slice(0, 80)
  if (desc) return desc.trim().slice(0, 80)
  const first = body.split(/\r?\n/)
    .filter((l) => l.trim() && !/^#/.test(l) && !/^>/.test(l) && !noise(l) && !/^[-*][ \t]*\[[ xX]?\]/.test(l))
    .join(' ')
  return String((first.split(/[。；]/)[0] || '')).trim().slice(0, 80)
}

/** 复盘主题：tags 优先；没有就按标题关键词粗归（只影响图上分组，改 tags 即可纠正） */
const THEME_RULES = [
  ['dom', /dom|DOM|渲染器|截图|探针|白屏|面板|webview|下拉/i],
  ['git', /git|提交|回滚|暂存|CRLF|行尾|diff/i],
  ['token', /token|用量|上下文|会话太长|zstd/i],
  ['renderers', /renderers\.js/i],
  ['流程', /流程|顺序|自检|验证|观测|技能|判据/i],
]
function themeOf(title, tags) {
  const t = (tags || []).filter((x) => x && x !== '决策' && x !== '坑' && x !== '定论')
  if (t.length) return String(t[0])
  const s = String(title || '')
  for (const [name, re] of THEME_RULES) if (re.test(s)) return name
  return ''
}

/** 一条分条记忆的摘要（渲染器读它画点、算联想边） */
function entryOf(file, kind, extra) {
  const text = fs.readFileSync(file, 'utf8')
  const fm = fmOfText(text)
  const title = titleOf(file)
  const date = dateOf(file, fm)
  const out = {
    path: kind + '\\' + path.basename(file),
    kind,
    title,
    displayTitle: displayTitleOf(title),
    summary: summaryOf(text),
    date,
    tags: tagsOf(text),
    distinct: distinctOfText(text),
    evidence: evidenceOf(text),
    // 2026-11-14：expires/consolidated_into 进索引——召回凭前者过滤过期，check 凭后者查回链断掉
    expires: ((fm.match(/^expires:[ \t]*(\d{4}-\d{2}-\d{2})/m) || [])[1] || ''),
    consolidatedInto: ((fm.match(/^consolidated_into:[ \t]*([^\r\n]+)/m) || [])[1] || '').trim(),
    size: fs.statSync(file).size,
    archived: kind === '归档',
    source: ((fm.match(/^source:[ \t]*(.+)$/m) || [])[1] || '').trim(),
    person: ((fm.match(/^person:[ \t]*(.+)$/m) || [])[1] || '').trim(),
    confidence: ((fm.match(/^confidence:[ \t]*([^\r\n]+)/m) || [])[1] || '').trim(),
    about: ((fm.match(/^about:[ \t]*([^\r\n]+)/m) || [])[1] || '').trim(),
  }
  if (kind === '定论') out.theme = displayTitleOf(title)
  else if (kind === '决策' || kind === '坑') out.theme = themeOf(title, out.tags)
  // 「聊过什么」的通道取 frontmatter 的 source（面板 / QQ / 微信 / 飞书）
  if (kind === '对话') out.channel = out.source
  // 归档不再和活文档同名：显示成「留档 · 11-18 …」，免得图上两个「场景私有记忆」
  if (kind === '归档') out.displayTitle = ('留档 · ' + (date ? date.slice(5) + ' ' : '') + displayTitleOf(title)).trim()
  return Object.assign(out, extra || {})
}

/* ---------------------------------------- 场景目录（派生：给神经元一份完整场景清单）
//  2026-11-13 用户报「模块里只有 5 个场景，社交/胡闹没进来」：渲染器的目录扫描走 oaApi.filesLocal，
//  真实壳没有这个 IPC ⇒ 自动进图一直静默失效，只剩手工登记表 5 个。
//  改成工具产出 `_共享记忆\场景目录.json`：每次 索引 / 写 / 收工 更新本场景，`索引 --all` 全量重建。
 */

function readSceneReg() {
  try { const d = JSON.parse(fs.readFileSync(SCENE_REG, 'utf8')); return Array.isArray(d.scenes) ? d : { version: 1, scenes: [] } } catch { return { version: 1, scenes: [] } }
}

function writeSceneReg(scenes) {
  const sorted = scenes.slice().sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh'))
  fs.mkdirSync(path.dirname(SCENE_REG), { recursive: true })
  fs.writeFileSync(SCENE_REG, JSON.stringify({ version: 1, generatedAt: new Date().toISOString(), scenes: sorted }, null, 2) + '\n', 'utf8')
}

/** 单场景登记：名字 / 场景 id / 面板 / 分条数 / 是否有私有记忆与身份卡 */
function sceneRegUpsert(name, entryCount) {
  const sc = sceneOf(name) || {}
  const dir = path.join(MEMROOT, name)
  const row = {
    name,
    id: String(sc.id || ''),
    panels: (sc.panels || []).filter((p) => p && p.id).map((p) => p.id),
    entries: Number(entryCount) || 0,
    profile: profileOf(name),
    hasPrivate: fs.existsSync(path.join(dir, '场景私有记忆.md')),
    hasIdentity: fs.existsSync(path.join(dir, '身份卡.md')),
    updatedAt: new Date().toISOString(),
  }
  const cur = readSceneReg().scenes || []
  writeSceneReg(cur.filter((x) => x.name !== name).concat([row]))
}

function cmdIndexAll() {
  const dirs = fs.readdirSync(MEMROOT, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('_')).map((e) => e.name).sort()
  let n = 0
  let total = 0
  for (const d of dirs) {
    const p = path.join(MEMROOT, d)
    const mark = ['场景私有记忆.md', '身份卡.md', '_索引.json'].some((f) => fs.existsSync(path.join(p, f)))
    if (!mark) continue
    if (cmdIndex(d, true) !== 0) continue
    n++
    try { total += (JSON.parse(fs.readFileSync(path.join(p, '_索引.json'), 'utf8')).entries || []).length } catch {}
  }
  const scenes = readSceneReg().scenes.filter((s) => fs.existsSync(path.join(MEMROOT, s.name)))
  writeSceneReg(scenes)
  console.log('✓ 场景目录已重建：' + scenes.length + ' 个场景（索引 ' + n + ' 个 · 分条 ' + total + ' 条）')
  scenes.forEach((s) => console.log('  ' + s.name + '  [' + (s.id || '?') + ']  面板 ' + (s.panels.join('/') || '—') + '  分条 ' + s.entries))
  return 0
}

/** 目录下所有 md（递归；`_` 开头的元文件跳过） */
function walkMd(root) {
  const out = []
  if (!fs.existsSync(root)) return out
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    const abs = path.join(root, e.name)
    if (e.isDirectory()) { out.push(...walkMd(abs)); continue }
    if (!e.name.endsWith('.md') || e.name.startsWith('_')) continue
    out.push(abs)
  }
  return out.sort()
}

/** 待办：`_待办.md` 的 `- [ ]` 行逐条成条目（勾掉的只计数、不进图） */
function todoEntries(dir) {
  const f = path.join(dir, '_待办.md')
  if (!fs.existsSync(f)) return []
  const text = fs.readFileSync(f, 'utf8')
  const out = []
  text.split(/\r?\n/).forEach((line) => {
    const m = line.match(/^[ \t]*[-*][ \t]*\[([ xX]?)\][ \t]*(.+)$/)
    if (!m || (m[1] && m[1].toLowerCase() === 'x')) return
    const title = String(m[2]).trim()
    if (!title) return
    out.push({
      path: '_待办.md', kind: '待办', title, displayTitle: displayTitleOf(title),
      summary: '', date: '', tags: [], distinct: [], evidence: [], expires: '', consolidatedInto: '',
      size: fs.statSync(f).size, archived: false, source: '', person: '', theme: '', status: 'open',
    })
  })
  return out
}

/* 派生条目（2026-11-25）：社交 / 本地电脑的真实记忆不在 .md 里，在 data\*.json 里。
//  不再要求用户手工抄一遍——索引时读事实源，生成「人物 / 记录」条目，点开仍指向原始 json。
//  只读、不改数据；文件不在就跳过（干净机器上不报错）。 */
const DATA_DIR = path.join(GUI, 'data')
function readJsonLoose(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')) } catch { return null }
}
function dateOfTs(ts) {
  if (!ts) return ''
  const d = new Date(Number(ts))
  if (isNaN(d.getTime())) return ''
  const p2 = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`
}
function makeEntry(o) {
  return Object.assign({
    path: '', kind: '记忆', title: '', displayTitle: '', summary: '', date: '', tags: [],
    distinct: [], evidence: [], expires: '', consolidatedInto: '', size: 0, archived: false,
    source: '', person: '', confidence: '', about: '', channel: '', theme: '', status: '',
  }, o || {})
}

/** 社交：一个人一条（跨群/跨私聊合并），带渠道、消息数、熟悉/好感与最近一次 */
function derivedSocial() {
  const j = readJsonLoose(path.join(DATA_DIR, '社交关系.json'))
  const people = (j && j.people) || {}
  const byName = new Map()
  for (const k of Object.keys(people)) {
    const v = people[k] || {}
    const nm = String(v.preferredName || v.name || '').trim()
    if (!nm) continue
    const cur = byName.get(nm) || {
      name: String(v.name || ''), name2: nm, role: String(v.role || ''), channels: [],
      chats: 0, msgs: 0, fam: 0, aff: 0, stage: '', last: 0, keys: [],
    }
    if (v.channel && cur.channels.indexOf(v.channel) < 0) cur.channels.push(String(v.channel))
    cur.chats++
    cur.msgs += Number((v.stats && v.stats.messages) || 0)
    const fam = Number((v.manual && v.manual.familiarity) != null ? v.manual.familiarity : v.familiarityBase) || 0
    const aff = Number((v.manual && v.manual.affinity) != null ? v.manual.affinity : v.affinityBase) || 0
    cur.fam = Math.max(cur.fam, fam); cur.aff = Math.max(cur.aff, aff)
    cur.stage = String(v.lastStage || cur.stage)
    cur.last = Math.max(cur.last, Number((v.stats && v.stats.lastAt) || 0))
    cur.keys.push(k)
    byName.set(nm, cur)
  }
  const out = []
  const STAGE_CN = { inner: '自己人', close: '亲近', friend: '朋友', known: '认识', stranger: '陌生' }
  for (const cur of byName.values()) {
    out.push(makeEntry({
      path: path.join(DATA_DIR, '社交关系.json'),
      kind: '人物', title: cur.name2 + (cur.role ? '（' + cur.role + '）' : ''),
      displayTitle: cur.name2, date: dateOfTs(cur.last),
      summary: '渠道 ' + (cur.channels.join('/') || '—') + ' · ' + cur.chats + ' 个会话 · 消息 ' + cur.msgs
        + ' · 熟悉 ' + cur.fam + ' / 好感 ' + cur.aff + (cur.stage ? (' · ' + (STAGE_CN[cur.stage] || cur.stage)) : ''),
      person: cur.name2, channel: cur.channels.join('/'), tags: ['社交'],
      size: 0, status: '',
    }))
  }
  return out
}

/** 本地电脑：清理台账逐批一条 + 最近一次扫描一条（数字都来自 data\*.json，不手写） */
function derivedOps() {
  const out = []
  const log = readJsonLoose(path.join(DATA_DIR, 'pc-cleanup-log.json'))
  for (const e of (log && Array.isArray(log.entries) ? log.entries : [])) {
    const freed = Number(e.freed) || 0
    out.push(makeEntry({
      path: path.join(DATA_DIR, 'pc-cleanup-log.json'), kind: '记录',
      title: '清理 ' + freed + 'GB：' + String(e.what || ''), displayTitle: '清理 ' + freed + 'GB',
      summary: [String(e.what || ''), String(e.note || '')].filter(Boolean).join(' · '),
      date: String(e.date || ''), tags: ['清理台账'], theme: '清理',
    }))
  }
  const scan = readJsonLoose(path.join(DATA_DIR, 'pc-cleanup-scan.json'))
  if (scan) {
    const drives = (Array.isArray(scan.drives) ? scan.drives : []).map((d) => String(d.letter || '')).filter(Boolean)
    const junk = Number(scan.junkTotalGb) || 0
    const top = (Array.isArray(scan.items) ? scan.items : []).filter((x) => x && Number(x.gb) > 0)
      .sort((a, b) => Number(b.gb) - Number(a.gb))[0] || null
    out.push(makeEntry({
      path: path.join(DATA_DIR, 'pc-cleanup-scan.json'), kind: '记录',
      title: '扫描 ' + (drives.join('/') || '本机') + ' · ' + (Number(scan.tookSec) || 0) + ' 秒',
      displayTitle: '最近一次磁盘扫描', date: dateOfTs(new Date(scan.scannedAt || 0).getTime()),
      summary: (drives.join('/') || '—') + ' 三盘 · 门槛 ' + (Number(scan.minGb) || 0) + 'GB · 深度 '
        + (Number(scan.depth) || 0) + (scan.truncated ? ' · 已截断' : '')
        + (junk ? (' · 可清 ' + junk + 'GB') : '')
        + (top ? (' · 最大 ' + String(top.path) + ' ' + Number(top.gb) + 'GB') : ''),
      tags: ['扫描'], theme: '扫描',
    }))
  }
  return out
}

function cmdIndex(arg, quiet) {
  return withLock(INDEX_LOCK, () => cmdIndexInner(arg, quiet))
}

function cmdIndexInner(arg, quiet) {
  const name = findSceneDir(arg) || arg
  const dir = path.join(MEMROOT, name)
  if (!fs.existsSync(dir)) { console.error('✗ 找不到场景目录：' + arg); return 2 }
  const profile = profileOf(path.basename(dir))
  const entries = []  // 1. 三件套（决策 / 坑 / 通知）：`_` 元文件不进图（`_索引.md` 不是一条记忆）
  for (const k of KINDS) for (const f of kindFiles(dir, k)) {
    if (f.startsWith('_')) continue
    entries.push(entryOf(path.join(dir, k, f), k))
  }
  // 「记忆\」是人格/桌宠这类非 决策/坑 的要点存储，有就一起收（不强制）
  // 2026-11-26 修：原来只扫顶层，人格的学习笔记落在 `记忆\学习\` 子目录 ⇒ 索引缺条目、check/体检 exit 1。
  //   改成整棵子树收（与 sceneMdFiles 对账口径一致），path 保留子目录，图上才能点开原文件。
  const memDir = path.join(dir, '记忆')
  if (fs.existsSync(memDir)) {
    for (const abs of walkMd(memDir)) {
      const rel = path.relative(memDir, abs).replace(/\\/g, '\\')
      // 2026-12-03：`记忆\归档\` 下的是留档，不是活记忆——标成 归档，召回端才会真的跳过。
      const archived = rel.split('\\').some((s) => s === '归档')
      entries.push(entryOf(abs, archived ? '归档' : '记忆', { path: '记忆\\' + rel }))
    }
  }
  // 「定论\」是 `沉淀` 产出的语义层（派生草案），一起进索引 ⇒ 神经元下钻能看到
  const disDir = path.join(dir, DISTILL_DIR)
  if (fs.existsSync(disDir)) {
    for (const f of fs.readdirSync(disDir).filter((x) => x.endsWith('.md')).sort()) entries.push(entryOf(path.join(disDir, f), DISTILL_DIR))
  }
  // 「归档\」也进索引（2026-11-14）：不再"搬进归档=全忘"——不注入、不默认召回，但机器仍看得到（半记得）
  const arcDir = path.join(dir, '归档')
  if (fs.existsSync(arcDir)) {
    for (const f of fs.readdirSync(arcDir).filter((x) => x.endsWith('.md')).sort()) entries.push(entryOf(path.join(arcDir, f), '归档'))
  }
  // 人格（2026-11-25）：真正属于她的是「聊过什么 / 这一周 / 答应没办」，不按 决策/坑 收
  if (profile === 'persona') {
    for (const kind of ['对话', '日记']) {
      const base = path.join(dir, kind)
      for (const abs of walkMd(base)) {
        const rel = path.relative(base, abs).replace(/\\/g, '\\')
        entries.push(entryOf(abs, kind, { path: kind + '\\' + rel }))
      }
    }
    entries.push(...todoEntries(dir))
  }
  // 生活（2026-11-25）：她过日子的地方——内容记录 + 日记/周记 + 答应没办
  if (profile === 'life') {
    for (const kind of ['内容', '日记']) {
      const base = path.join(dir, kind)
      for (const abs of walkMd(base)) entries.push(entryOf(abs, kind, { path: kind + '\\' + path.relative(base, abs).replace(/\\/g, '\\') }))
    }
    entries.push(...todoEntries(dir))
  }
  // 项目（2026-11-25 补漏）：交接与项目薄卡原来不进索引，图上一直看不到
  if (profile === 'project') {
    for (const kind of ['面板交接', '项目记忆']) {
      for (const abs of walkMd(path.join(dir, kind))) entries.push(entryOf(abs, kind))
    }
  }
  // 通道（2026-11-25）：真实记忆在 data\社交关系.json —— 一个人一条，别只剩两条机制决策
  if (profile === 'channel') entries.push(...derivedSocial())
  // 运维（2026-11-25）：清理台账 / 最近扫描在 data\pc-cleanup-*.json —— 逐批一条 + 扫描一条
  if (profile === 'ops') entries.push(...derivedOps())
  entries.sort((a, b) => String(b.date).localeCompare(String(a.date)))
  const out = { version: 2, scene: path.basename(dir), profile, generatedAt: new Date().toISOString(), entries }
  fs.writeFileSync(path.join(dir, '_索引.json'), JSON.stringify(out, null, 2) + '\n', 'utf8')
  sceneRegUpsert(path.basename(dir), entries.length)     // 场景目录：神经元靠它把新场景画进来
  if (!quiet) console.log(`✓ 索引已写：${path.basename(dir)}\\_索引.json（${entries.length} 条 · ${PROFILE_NAME[profile] || profile}）`)
  return 0
}

/* --------------------------------------------------- 拆（一次性还债，可 dry） */

function cmdSplit(arg) {
  const name = findSceneDir(arg) || arg
  const dir = path.join(MEMROOT, name)
  const main = path.join(dir, '场景私有记忆.md')
  if (!fs.existsSync(main)) { console.error('✗ 找不到 ' + main + '（先跑 init）'); return 2 }
  const text = fs.readFileSync(main, 'utf8')

  // 1. 找 §五 并按条目切；只有「日期开头的条目」能拆成文件，其余原样保留在 §五（绝不静默丢内容）
  const sec = sectionOf(text, '五|坑与决策')
  if (!sec) { console.error('✗ 找不到 §五 段（## 五、坑与决策）'); return 3 }
  const all = bulletsOf(sec.body)
  const DATED = /^-\s*\d{4}-\d{2}-\d{2}/
  const dated = all.filter((b) => DATED.test(b.text))
  const keep = all.filter((b) => !DATED.test(b.text)).map((b) => b.text)
  if (!dated.length) { console.log('· ' + name + '：§五 没有日期条目（已是下标或只有备注）⇒ 不用拆'); return 0 }
  const plans = dated.map((b) => { const m = metaOfBullet(b.text); return { ...m, file: m.date + '-' + slugOf(m.title) + '.md' } })

  // 2. 计划与对账（先打印，--dry 到此为止）
  const origBytes = Buffer.byteLength(sec.body)
  const newBytes = plans.reduce((s, p) => s + Buffer.byteLength(p.body) + 160, 0)
  console.log('\n' + name + '：§五 ' + origBytes + ' B / ' + plans.length + ' 条 → 决策 ' + plans.filter((p) => p.kind === '决策').length + ' 篇 · 坑 ' + plans.filter((p) => p.kind === '坑').length + ' 篇（正文合计约 ' + newBytes + ' B）'
    + (keep.length ? ' · 另有 ' + keep.length + ' 条无日期备注原样保留' : ''))
  plans.forEach((p) => console.log('  ' + p.date + ' ' + p.kind + ' | ' + p.title + ' → ' + p.kind + '\\' + p.file))
  if (flagOn('--dry')) { console.log('\n[dry] 未落盘。确认后去掉 --dry 重跑。'); return 0 }

  // 3. 原文整份进 归档\（只进不改），再逐条落盘；同名自动加序号，绝不覆盖既有条目
  const archName = `场景私有记忆-${stamp().replace(/[-: ]/g, '').slice(0, 12)}-拆分前.md`
  fs.writeFileSync(path.join(dir, '归档', archName), text, 'utf8')
  let wrote = 0
  for (const p of plans) {
    const sub = path.join(dir, p.kind)
    fs.mkdirSync(sub, { recursive: true })
    let file = p.file
    let n = 1
    while (fs.existsSync(path.join(sub, file))) file = p.file.replace(/\.md$/, '-' + (++n) + '.md')
    wrote++
    const fm = ['---', 'title: ' + p.title, 'date: ' + p.date,
      'tags: [' + [p.kind, p.tag].filter(Boolean).join(', ') + ']', 'source: 场景私有记忆.md §五（' + dayStr() + ' 拆分）']
    const ev = evidenceOf(p.body)
    if (ev.length) fm.push('evidence:', ...ev.map((e) => '  - ' + e))
    fm.push('---')
    fs.writeFileSync(path.join(sub, file), fm.join('\r\n') + '\r\n\r\n# ' + p.title + '\r\n\r\n' + p.body.replace(/\r?\n/g, '\r\n') + '\r\n', 'utf8')
    indexAdd(dir, p.kind + '\\' + file, p.title)
  }
  // 4. §五 换成下标（正文已在分条文件里；无日期备注原样带上）
  const pointer = renderPointerSec(dir, '一条一个文件（' + dayStr() + ' 从 §五 拆分，原文整份在 `归档\\' + archName + '`）。', keep)
  const lines = text.split(/\r?\n/)
  const rebuilt = lines.slice(0, sec.start).join('\r\n') + '\r\n' + pointer + '\r\n' + lines.slice(sec.end).join('\r\n')
  fs.writeFileSync(main, rebuilt, 'utf8')
  cmdIndex(name, true)
  console.log('✓ 已拆：' + plans.length + ' 条 → 分条目录 · 原文归档 归档\\' + archName)
  console.log('✓ §五 已换成下标（' + Buffer.byteLength(renderPointerSec(dir)) + ' B）：' + (Buffer.byteLength(rebuilt) / 1024).toFixed(1) + ' KB 主文件')
  if (cmdCheck(name) !== 0) { console.error('✗ 已拆分但自检未过 → 按上面的条目修完'); return 1 }
  return 0
}

/* --------------------------------------------------- 整理（旧条目搬 归档\） */

/* 2026-11-14（防断链）：整理搬归档前先算"被引用集合"——
//  ① 定论\*.md 的 sources 指向的条目；② 活条目 evidence 指向本场景记忆文件本身的引用。
//  被引用的旧条目不搬：一搬，定论来源/证据立刻悬空（归档只进不改，回退还得手搬）。
//  真要连它们一起归档：先改写引用，或加 --强搬（check 会把悬空的定论来源报出来）。 */
function refsOfScene(dir) {
  const refs = new Set()
  const disDir = path.join(dir, DISTILL_DIR)
  if (fs.existsSync(disDir)) {
    for (const f of fs.readdirSync(disDir).filter((x) => x.endsWith('.md'))) {
      const txt = fs.readFileSync(path.join(disDir, f), 'utf8')
      const srcs = ((txt.match(/^sources:\r?\n((?:[ \t]*-[^\r\n]*\r?\n?)+)/m) || [])[1] || '')
        .split(/\r?\n/).map((s) => s.replace(/^[ \t]*-[ \t]*/, '').trim()).filter(Boolean)
      for (const s of srcs) refs.add(path.resolve(path.join(dir, s.replace(/\//g, path.sep))))
    }
  }
  for (const k of KINDS) for (const f of kindFiles(dir, k)) {
    const txt = fs.readFileSync(path.join(dir, k, f), 'utf8')
    for (const ref of evidenceOf(txt)) {
      const p = String(ref).split('::')[0]
      const abs = path.isAbsolute(p)
        ? p
        : [WORKBENCH_ROOT, path.resolve(WORKBENCH_ROOT, '..')].map((b) => path.join(b, p)).find((x) => fs.existsSync(x))
      if (abs && path.resolve(abs).startsWith(path.resolve(dir) + path.sep)) refs.add(path.resolve(abs))
    }
  }
  return refs
}

function cmdTidy(arg) {
  const name = findSceneDir(arg) || arg
  const dir = path.join(MEMROOT, name)
  if (!fs.existsSync(dir)) { console.error('✗ 找不到场景目录：' + arg); return 2 }
  const days = Number(val('--days') || KIND_OLD_DAYS)
  const cut = dayStr(new Date(Date.now() - days * 86400000))
  const moved = []
  for (const k of KINDS) {
    for (const f of kindFiles(dir, k)) {
      const d = (f.match(/^(\d{4}-\d{2}-\d{2})/) || [])[1]
      if (d && d < cut) moved.push({ k, f })
    }
  }
  console.log('\n' + name + '：' + days + ' 天前（<' + cut + '）' + moved.length + ' 篇待搬 归档\\')
  moved.forEach((m) => console.log('  ' + m.k + '\\' + m.f))
  if (!moved.length) return 0
  // 1. 搬前查引用：被 定论.sources / 他条 evidence 引用的不搬（--强搬 连它们一起搬，断链后果 check 会报）
  const refs = refsOfScene(dir)
  const skip = []
  const go = []
  for (const m of moved) {
    const abs = path.resolve(path.join(dir, m.k, m.f))
    if (refs.has(abs) && !flagOn('--强搬')) skip.push(m.k + '\\' + m.f)
    else go.push(m)
  }
  if (skip.length) {
    console.log('\n⏸ ' + skip.length + ' 篇被 定论.sources / 他条 evidence 引用，不搬（一搬就断链）：')
    skip.forEach((s) => console.log('  ' + s))
    console.log('   要么先改写引用再整理，要么加 --强搬 连它们一起归档（悬空的定论来源会被 check 报出来）')
  }
  if (flagOn('--dry')) { console.log('[dry] 将搬 ' + go.length + ' 篇、跳过 ' + skip.length + ' 篇。确认后去掉 --dry 重跑。'); return 0 }
  if (!go.length) { console.log('\n· 全部被引用、一篇未搬：先处理引用再整理'); return 0 }
  // 2. 搬剩余的 + 登记 + 重写 §五 下标 + 重建索引 + 自检
  for (const m of go) {
    fs.renameSync(path.join(dir, m.k, m.f), path.join(dir, '归档', m.f))
    indexAdd(dir, '归档\\' + m.f, '旧条目（自动整理搬入）', '留档')
  }
  const pointer = renderPointerSec(dir, '旧条目已搬 `归档\\`（<' + cut + '，' + go.length + ' 篇' + (skip.length ? '；' + skip.length + ' 篇被引用未搬' : '') + '）。')
  const text = fs.readFileSync(path.join(dir, '场景私有记忆.md'), 'utf8')
  const sec = sectionOf(text, '五|坑与决策')
  if (sec) {
    const lines = text.split(/\r?\n/)
    fs.writeFileSync(path.join(dir, '场景私有记忆.md'), lines.slice(0, sec.start).join('\r\n') + '\r\n' + pointer + lines.slice(sec.end).join('\r\n'), 'utf8')
  }
  cmdIndex(name, true)
  console.log('✓ 已搬 ' + go.length + ' 篇进 归档\\，§五 下标已重算')
  if (cmdCheck(name) !== 0) { console.error('✗ 已整理但自检未过'); return 1 }
  return 0
}

/* --------------------------------------------------- 记忆条目：纠错 / 软删 / 回收站（2026-11-30）
//  用户偏好「记忆自动采集、人工只做纠错」：这里不提供手工新增（新增走自动流水线 + 写 --类 决策|坑），
//  只提供三件事：① 纠错（改标题 / 要点 / 正文，原文件留 .bak）② 软删（进 回收站\，可恢复）③ 回收站（列 / 恢复 / 清空）。
//  软删 ≠ 整理搬 归档\：归档是"旧了自动留档"，回收站是"错了人删"；回收站条目不进索引、不召回。
*/

const TRASH_DIR = '回收站'
const TRASH_MANIFEST = '_清单.json'

/** 把 rel（决策\xx.md / 记忆\学习\xx.md）解析到 <场景目录>\<类>\<文件>；
 *  业务三件套仍只收一层；人格 记忆/对话 允许子目录，但拒绝越界、归档、回收站和 `_` 元文件。 */
function entryResolve(dir, rel) {
  const kinds = entryKindsOf(dir)
  const r = String(rel || '').replace(/\//g, path.sep).trim()
  if (!r || r.includes('..') || path.isAbsolute(r)) return { err: '路径不对：' + rel }
  const seg = r.split(/[\\/]+/).filter(Boolean)
  if (seg.length < 2 || !kinds.includes(seg[0]) || !seg[seg.length - 1].endsWith('.md')) {
    return { err: '只收 ' + kinds.join(' / ') + ' 下的 .md：' + rel }
  }
  if (seg.some((s) => s === '归档' || s === '回收站' || s.startsWith('_'))) {
    return { err: '归档 / 回收站 / _ 元文件不在这里改：' + rel }
  }
  if (KINDS.includes(seg[0]) && seg.length !== 2) return { err: '决策 / 坑 / 通知 只收一层 .md：' + rel }
  const file = seg.slice(1).join('\\')
  const abs = path.join(dir, ...seg)
  const base = path.resolve(dir)
  if (!path.resolve(abs).startsWith(base + path.sep)) return { err: '路径越界：' + rel }
  if (!fs.existsSync(abs)) return { err: '条目不存在：' + rel }
  const st = fs.lstatSync(abs)
  if (st.isSymbolicLink() || !st.isFile()) return { err: '不是普通文件：' + rel }
  return { kind: seg[0], file, sub: seg.slice(1, -1).join('\\'), abs, rel: seg.join('\\') }
}

/** 人格 记忆 / 对话 的 `_索引.md` 是 persona-memory 维护的；改标题 / 软删 / 恢复时要把那一行跟着改。
 *  业务三件套的 `_索引.md` 由 §五 指针维护，不走这里。 */
function refreshPersonaRecent(dir) {
  if (profileOf(path.basename(dir)) !== 'persona') return
  try {
    const r = spawnSync(process.execPath, [path.join(__HERE, 'persona-memory.mjs'), '近期'], { cwd: WORKBENCH_ROOT, encoding: 'utf8', timeout: 60000 })
    if (r.status !== 0) {
      const msg = String((r.stdout || '') + (r.stderr || '')).trim().slice(-200)
      console.error('⚠ _近期.md 没刷新：' + (msg || ('退出码 ' + r.status)))
    }
  } catch (e) { console.error('⚠ _近期.md 没刷新：' + ((e && e.message) || e)) }
}

function rewritePersonaIndex(dir, kind, oldRel, newRel, title, date, source, confidence, expires) {
  if (profileOf(path.basename(dir)) !== 'persona' || !PERSONA_KINDS.includes(kind)) return
  const f = path.join(dir, kind, '_索引.md')
  if (!fs.existsSync(f)) return
  let lines = fs.readFileSync(f, 'utf8').split(/\r?\n/)
  if (oldRel) lines = lines.filter((l) => !l.includes('`' + oldRel + '`'))
  if (newRel && !lines.some((l) => l.includes('`' + newRel + '`'))) {
    const mark = kind === '记忆'
      ? (confidence === 'guess' ? ' · [推测]' : confidence === 'state' ? ' · [状态]' : '') + (expires ? ' · 至 ' + expires : '')
      : ''
    const prefix = kind === '对话'
      ? '- ' + (date || dayStr()) + ' · ' + (source || '面板') + ' · ' + (title || '')
      : '- ' + (date || dayStr()) + ' · ' + (title || '')
    lines.push(prefix + mark + ' · `' + newRel + '`')
  }
  fs.writeFileSync(f, lines.join('\r\n').replace(/\s*$/, '\r\n'), 'utf8')
}

function trashDirOf(dir) { return path.join(dir, TRASH_DIR) }
function trashManifestOf(dir) { return path.join(trashDirOf(dir), TRASH_MANIFEST) }

function readTrash(dir) {
  try {
    const j = JSON.parse(fs.readFileSync(trashManifestOf(dir), 'utf8'))
    return Array.isArray(j.items) ? j.items : []
  } catch { return [] }
}

function writeTrash(dir, items) {
  fs.mkdirSync(trashDirOf(dir), { recursive: true })
  fs.writeFileSync(trashManifestOf(dir), JSON.stringify({ items }, null, 2) + '\n', 'utf8')
}

/** 重算 §五 下标（保留「原 §五 未归类条目」的旧备注），不动其它节 */
function refreshPointer(dir, note) {
  const mainPath = path.join(dir, '场景私有记忆.md')
  if (!fs.existsSync(mainPath)) return
  const text = fs.readFileSync(mainPath, 'utf8')
  const sec = sectionOf(text, '五|坑与决策')
  if (!sec) return
  const keepLines = []
  const km = sec.body.match(/### 原 §五 未归类条目[^\r\n]*\r?\n([\s\S]*)$/)
  if (km) km[1].split(/\r?\n/).map((s) => s.trim()).filter(Boolean).forEach((s) => keepLines.push(s))
  const lines = text.split(/\r?\n/)
  fs.writeFileSync(mainPath, lines.slice(0, sec.start).join('\r\n') + '\r\n' + renderPointerSec(dir, note, keepLines) + lines.slice(sec.end).join('\r\n'), 'utf8')
}

function cmdEntries(arg) {
  const name = findSceneDir(arg) || arg
  const dir = path.join(MEMROOT, name)
  if (!fs.existsSync(dir)) { console.error('✗ 找不到场景目录：' + arg); return 2 }
  const kinds = entryKindsOf(dir)
  const items = []
  for (const k of kinds) for (const e of entryFilesOf(dir, k)) {
    const abs = path.join(dir, k, e.file)
    const fm = fmOfText(fs.readFileSync(abs, 'utf8'))
    items.push({
      rel: k + '\\' + e.file, kind: k, file: e.file, title: titleOf(abs),
      date: (path.basename(e.file).match(/^(\d{4}-\d{2}-\d{2})/) || [])[1] || '',
      size: fs.statSync(abs).size, points: bulletsOfFile(abs).length,
      confidence: ((fm.match(/^confidence:[ \t]*([^\r\n]+)/m) || [])[1] || '').trim(),
      expires: ((fm.match(/^expires:[ \t]*(\d{4}-\d{2}-\d{2})/m) || [])[1] || '')
    })
  }
  items.sort((a, b) => String(b.date).localeCompare(String(a.date)) || a.kind.localeCompare(b.kind))
  if (argv.includes('--json')) { console.log(JSON.stringify({ ok: true, scene: name, items, trash: readTrash(dir).length })); return 0 }
  if (!items.length) { console.log(name + '：没有分条记忆（' + kinds.join(' / ') + ' 都是空的）'); return 0 }
  items.forEach((it) => console.log('  ' + it.rel + '  ' + (it.points ? it.points + ' 点 · ' : '') + it.title))
  console.log('\n共 ' + items.length + ' 条；回收站 ' + readTrash(dir).length + ' 条')
  return 0
}

function cmdReadEntry(arg) {
  const name = findSceneDir(arg) || arg
  const dir = path.join(MEMROOT, name)
  if (!fs.existsSync(dir)) { console.error('✗ 找不到场景目录：' + arg); return 2 }
  const rel = (val('--路径') || val('--rel') || '').trim()
  const r = entryResolve(dir, rel)
  if (r.err) { console.error('✗ ' + r.err); return 2 }
  const text = fs.readFileSync(r.abs, 'utf8')
  if (argv.includes('--json')) { console.log(JSON.stringify({ ok: true, rel: r.rel, kind: r.kind, title: titleOf(r.abs), text })); return 0 }
  console.log(text)
  return 0
}

function cmdEditEntry(arg) {
  const name = findSceneDir(arg) || arg
  const dir = path.join(MEMROOT, name)
  if (!fs.existsSync(dir)) { console.error('✗ 找不到场景目录：' + arg); return 2 }
  const rel = (val('--路径') || val('--rel') || '').trim()
  const r = entryResolve(dir, rel)
  if (r.err) { console.error('✗ ' + r.err); return 2 }
  const newTitle = (val('--标题') || val('--title') || '').trim()
  const bodyFile = val('--正文') || val('--body')
  const points = val('--要点')
  let newConf = (val('--性质') || val('--confidence') || '').trim()
  let newExpiresRaw = (val('--过期') || val('--expires') || '').trim()
  const newPerson = (val('--关于') || val('--person') || '').trim()
  const newEvidence = (val('--证据') || val('--evidence') || '').trim()
  if (!newTitle && !bodyFile && !points && !newConf && !newExpiresRaw && !newPerson && !newEvidence) { console.error('✗ 至少要改一样：--标题 / --要点 / --正文 / --性质 / --过期 / --关于 / --证据'); return 2 }
  if (newTitle && !slugOf(newTitle)) { console.error('✗ 标题全是符号，改不出有效文件名：' + newTitle); return 2 }
  if (newConf) {
    const m = { '事实': 'fact', fact: 'fact', '状态': 'state', state: 'state', '推测': 'guess', guess: 'guess', '猜测': 'guess' }
    if (!m[newConf]) { console.error('✗ --性质 只认 事实 / 状态 / 推测：' + newConf); return 2 }
    newConf = m[newConf]
  }
  const dropExpires = /^(无|none|-)$/i.test(newExpiresRaw)
  if (newExpiresRaw && !dropExpires && !/^\d{4}-\d{2}-\d{2}$/.test(newExpiresRaw)) { console.error('✗ --过期 要 YYYY-MM-DD，或写「无」清掉：' + newExpiresRaw); return 2 }
  if (newConf === 'state' && !newExpiresRaw) {
    let base = (path.basename(r.file).match(/^(\d{4}-\d{2}-\d{2})/) || [])[1] || ''
    if (!/^\d{4}-\d{2}-\d{2}$/.test(base)) base = dayStr()
    const x = new Date(base + 'T00:00:00')
    x.setDate(x.getDate() + 30)
    const p = (n) => String(n).padStart(2, '0')
    newExpiresRaw = x.getFullYear() + '-' + p(x.getMonth() + 1) + '-' + p(x.getDate())
  }
  const orig = fs.readFileSync(r.abs, 'utf8')
  // 2026-12-03：面板可以把性质改成「事实」，但事实必须有出处；没有证据就落成「推测」，
  //   否则界面成了绕过指南的旁门（写入口有证据闸，改入口没有）。
  if (newConf === 'fact' && !newEvidence && !evidenceOf(orig).length) {
    newConf = 'guess'
    console.error('⚠ 这条没有 evidence（出处），标「事实」⇒ 按「推测」落盘；要事实先在正文补原文 / 文件::片段。')
  }
  const oldTitle = titleOf(r.abs)
  const title = newTitle || oldTitle
  let body = null
  if (bodyFile) {
    if (!fs.existsSync(path.resolve(bodyFile))) { console.error('✗ 正文文件不存在：' + bodyFile); return 2 }
    body = fs.readFileSync(path.resolve(bodyFile), 'utf8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
  } else if (points) {
    body = '## 要点\r\n' + points.split('|').map((s) => s.trim()).filter(Boolean).map((s) => '- ' + s).join('\r\n')
  }
  if (body != null) body = body.replace(/^\s*#\s+[^\r\n]*\r?\n/, '').trim().replace(/\r?\n/g, '\r\n')
  const keepFm = fmOfText(orig).split(/\r?\n/).filter((l) => l
    && !/^title:\s*/.test(l)
    && !(newConf && /^confidence:\s*/.test(l))
    && !(newExpiresRaw && /^expires:\s*/.test(l))
    && !(newPerson && /^(person|about):\s*/.test(l))
    && !(newEvidence && /^evidence:\s*/.test(l)))
  const fmLines = ['---', 'title: ' + title].concat(keepFm)
  if (newConf) fmLines.push('confidence: ' + newConf)
  if (newEvidence) fmLines.push('evidence: ' + newEvidence.replace(/\s*\r?\n\s*/g, ' ').slice(0, 300))
  if (newExpiresRaw && !dropExpires) fmLines.push('expires: ' + newExpiresRaw)
  if (newPerson) fmLines.push('about: ' + newPerson)
  fmLines.push('---')
  const fmOut = fmLines.join('\r\n')
  const bodyOut = body != null ? body : orig.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').replace(/^\s*#\s+[^\r\n]*\r?\n/, '').trim()
  const text = fmOut + '\r\n\r\n# ' + title + '\r\n\r\n' + bodyOut + '\r\n'
  fs.writeFileSync(r.abs + '.bak', orig, 'utf8')
  let file = r.file
  const renamed = newTitle && slugOf(newTitle) !== slugOf(oldTitle)
  if (renamed) {
    const d = (path.basename(r.file).match(/^(\d{4}-\d{2}-\d{2})/) || [])[1] || dayStr()
    let nf = d + '-' + slugOf(title) + '.md'
    const base = path.join(dir, r.kind, r.sub || '')
    fs.mkdirSync(base, { recursive: true })
    let n = 1
    while (fs.existsSync(path.join(base, nf))) nf = d + '-' + slugOf(title) + '-' + (++n) + '.md'
    fs.unlinkSync(r.abs)
    file = (r.sub ? r.sub + '\\' : '') + nf
    fs.writeFileSync(path.join(base, nf), text, 'utf8')
    indexAdd(dir, r.kind + '\\' + file, title)
  } else {
    fs.writeFileSync(r.abs, text, 'utf8')
  }
  cmdIndex(name, true)
  const nowTitle = newTitle || oldTitle
  const nowDate = (path.basename(file).match(/^(\d{4}-\d{2}-\d{2})/) || [])[1] || ''
  const nowFm = fmOfText(text)
  const nowSource = (nowFm.match(/^source:\s*(.+)$/m) || [])[1] || ''
  const nowConf = (nowFm.match(/^confidence:\s*(\w+)/m) || [])[1] || ''
  const nowExp = (nowFm.match(/^expires:\s*(\d{4}-\d{2}-\d{2})/m) || [])[1] || ''
  if (profileOf(path.basename(dir)) === 'persona' && PERSONA_KINDS.includes(r.kind)) {
    rewritePersonaIndex(dir, r.kind, r.rel, r.kind + '\\' + file, nowTitle, nowDate, nowSource, nowConf, nowExp)
  } else {
    refreshPointer(dir, '条目已纠错' + (renamed ? '（标题改了）' : '') + '。')
  }
  refreshPersonaRecent(dir)
  if (argv.includes('--json')) { console.log(JSON.stringify({ ok: true, rel: r.kind + '\\' + file, title: nowTitle, renamed })); return 0 }
  console.log('✓ 已改：' + r.kind + '\\' + file + '（原文件留 .bak）')
  return 0
}

function cmdSoftDelete(arg) {
  const name = findSceneDir(arg) || arg
  const dir = path.join(MEMROOT, name)
  if (!fs.existsSync(dir)) { console.error('✗ 找不到场景目录：' + arg); return 2 }
  const rel = (val('--路径') || val('--rel') || '').trim()
  const reason = (val('--原因') || val('--reason') || '').trim().slice(0, 200)
  const r = entryResolve(dir, rel)
  if (r.err) { console.error('✗ ' + r.err); return 2 }
  const items = readTrash(dir)
  if (items.some((x) => x.rel === r.rel)) { console.error('✗ 这条已在回收站：' + r.rel); return 1 }
  fs.mkdirSync(path.join(trashDirOf(dir), r.kind), { recursive: true })
  const dest = path.join(trashDirOf(dir), r.kind, r.file)
  if (fs.existsSync(dest)) { console.error('✗ 回收站已有同名文件：' + r.rel + '（先恢复或清空再删）'); return 1 }
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.renameSync(r.abs, dest)
  items.push({ kind: r.kind, file: r.file, rel: r.rel, at: dayStr(), reason })
  writeTrash(dir, items)
  cmdIndex(name, true)
  if (profileOf(path.basename(dir)) === 'persona' && PERSONA_KINDS.includes(r.kind)) {
    rewritePersonaIndex(dir, r.kind, r.rel, '', '', '')
  } else {
    refreshPointer(dir, '已软删 ' + r.rel + (reason ? '（' + reason + '）' : '') + '，进 回收站\\。')
  }
  refreshPersonaRecent(dir)
  if (argv.includes('--json')) { console.log(JSON.stringify({ ok: true, rel: r.rel })); return 0 }
  console.log('✓ 已软删进 回收站\\：' + r.rel + (reason ? '（' + reason + '）' : ''))
  return 0
}

function cmdTrash(arg) {
  const name = findSceneDir(arg) || arg
  const dir = path.join(MEMROOT, name)
  if (!fs.existsSync(dir)) { console.error('✗ 找不到场景目录：' + arg); return 2 }
  const items = readTrash(dir)
  if (argv.includes('--json')) { console.log(JSON.stringify({ ok: true, scene: name, items })); return 0 }
  if (!items.length) { console.log(name + '：回收站是空的'); return 0 }
  items.forEach((it) => console.log('  ' + it.rel + '  ' + it.at + (it.reason ? '  ' + it.reason : '')))
  console.log('\n共 ' + items.length + ' 条')
  return 0
}

function cmdRestore(arg) {
  const name = findSceneDir(arg) || arg
  const dir = path.join(MEMROOT, name)
  if (!fs.existsSync(dir)) { console.error('✗ 找不到场景目录：' + arg); return 2 }
  const rel = (val('--路径') || val('--rel') || '').trim()
  const items = readTrash(dir)
  const it = items.find((x) => x.rel === rel)
  if (!it) { console.error('✗ 回收站里没有：' + rel); return 2 }
  const src = path.join(trashDirOf(dir), it.kind, it.file)
  if (!fs.existsSync(src)) { console.error('✗ 回收站文件丢了：' + rel + '（清单里有，文件不在）'); return 2 }
  const dest = path.join(dir, it.kind, it.file)
  if (fs.existsSync(dest)) { console.error('✗ 原位置已有同名文件：' + rel + '（先把活文档改名再恢复）'); return 1 }
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.renameSync(src, dest)
  writeTrash(dir, items.filter((x) => x.rel !== rel))
  cmdIndex(name, true)
  if (profileOf(path.basename(dir)) === 'persona' && PERSONA_KINDS.includes(it.kind)) {
    const text = fs.readFileSync(dest, 'utf8')
    const title = titleOf(dest)
    const date = (path.basename(it.file).match(/^(\d{4}-\d{2}-\d{2})/) || [])[1] || ''
    const fm = fmOfText(text)
    const source = (fm.match(/^source:\s*(.+)$/m) || [])[1] || ''
    const confidence = (fm.match(/^confidence:\s*(\w+)/m) || [])[1] || ''
    const expires = (fm.match(/^expires:\s*(\d{4}-\d{2}-\d{2})/m) || [])[1] || ''
    rewritePersonaIndex(dir, it.kind, '', it.rel, title, date, source, confidence, expires)
  } else {
    refreshPointer(dir, '已从回收站恢复 ' + rel + '。')
  }
  refreshPersonaRecent(dir)
  if (argv.includes('--json')) { console.log(JSON.stringify({ ok: true, rel })); return 0 }
  console.log('✓ 已恢复：' + rel)
  return 0
}

function cmdPurgeTrash(arg) {
  const name = findSceneDir(arg) || arg
  const dir = path.join(MEMROOT, name)
  if (!fs.existsSync(dir)) { console.error('✗ 找不到场景目录：' + arg); return 2 }
  const items = readTrash(dir)
  if (!items.length) { console.log(name + '：回收站是空的，没什么可清'); return 0 }
  if (flagOn('--dry')) { console.log('[dry] 将永久删除 ' + items.length + ' 条回收站条目（不可恢复）：'); items.forEach((x) => console.log('  ' + x.rel)); return 0 }
  for (const it of items) { const p = path.join(trashDirOf(dir), it.kind, it.file); if (fs.existsSync(p)) fs.unlinkSync(p) }
  writeTrash(dir, [])
  if (argv.includes('--json')) { console.log(JSON.stringify({ ok: true, purged: items.length })); return 0 }
  console.log('✓ 已永久删除 ' + items.length + ' 条（不可恢复）')
  return 0
}

function cmdSceneList() {
  const dirs = fs.existsSync(MEMROOT) ? fs.readdirSync(MEMROOT, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('_')).map((e) => e.name) : []
  const reg = readSceneReg().scenes || []
  const out = dirs.map((name) => {
    const sc = reg.find((x) => x.name === name) || {}
    const dir = path.join(MEMROOT, name)
    let n = 0
    for (const k of entryKindsOf(dir)) n += entryFilesOf(dir, k).length
    return { name, id: String(sc.id || ''), entries: n, trash: readTrash(dir).length }
  }).sort((a, b) => a.name.localeCompare(b.name, 'zh'))
  if (argv.includes('--json')) { console.log(JSON.stringify({ ok: true, scenes: out })); return 0 }
  out.forEach((s) => console.log('  ' + s.name + (s.id ? '  [' + s.id + ']' : '') + '  分条 ' + s.entries + ' · 回收站 ' + s.trash))
  console.log('\n共 ' + out.length + ' 个场景')
  return 0
}

  return {
    cmdCheckOa,
    sceneMdFiles,
    indexEntryExists,
    indexMismatch,
    cmdCheck,
    tagsOf,
    displayTitleOf,
    dateOf,
    summaryOf,
    themeOf,
    entryOf,
    readSceneReg,
    writeSceneReg,
    sceneRegUpsert,
    cmdIndexAll,
    walkMd,
    todoEntries,
    readJsonLoose,
    dateOfTs,
    makeEntry,
    derivedSocial,
    derivedOps,
    cmdIndex,
    cmdIndexInner,
    cmdSplit,
    refsOfScene,
    cmdTidy,
    entryResolve,
    refreshPersonaRecent,
    rewritePersonaIndex,
    trashDirOf,
    trashManifestOf,
    readTrash,
    writeTrash,
    refreshPointer,
    cmdEntries,
    cmdReadEntry,
    cmdEditEntry,
    cmdSoftDelete,
    cmdTrash,
    cmdRestore,
    cmdPurgeTrash,
    cmdSceneList,
  }
}
