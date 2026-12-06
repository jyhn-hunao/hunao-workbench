// 项目切换自检 —— 验证「程序开发 · 项目下拉」的后端（外壳\project-switch.js）
//
// 为什么要它：这个功能会改场景 json、Git 仓库指向、定位卡与场景索引四处；
// 手点一次只能证明一条路径，切回 / 未登记 / 非 git 仓这些分支必须自动跑。
//
// 2026-11-27 改口径：切项目**不再换会话**（会话永远留主会话那一条，人格 / 工位卡 / 记忆都跟会话走）。
//   所以头号断言变成「切完之后 sessionId / sessionTitle 一个字节都没动」——
//   这条一破，界面就会把用户从主会话换到项目会话，而且下拉里没有「主会话」项可以切回来。
//   连带地：没会话的项目现在**也能切**（只要登记过），未登记的项目才 needOnboard。
//
// 用法：node 12-源码照搬\外壳\scripts\project-switch-selfcheck.mjs
// 特点：全部在系统临时目录里做（复制真实的 code-dev.json / 定位卡 / 索引作底稿），
//       不碰正在跑的工作台，也不改真实场景。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PS = require('../project-switch.js');

const HERE = path.dirname(fileURLToPath(import.meta.url));       // 外壳\scripts
const SHELL = path.resolve(HERE, '..');                          // 外壳
const REAL_SCEN = path.join(SHELL, 'scenarios');

let pass = 0, fail = 0;
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (detail ? ' → ' + detail : '')); }
};

// ---------- 临时工作区 ----------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-project-switch-'));
const scenDir = path.join(tmp, 'scenarios');
const dshHome = path.join(tmp, 'dsh');
const projects = path.join(tmp, 'projects', 'myself');
for (const d of [scenDir, path.join(dshHome, 'storages', 'session_projcache', 'sessions'),
  path.join(dshHome, '场景记忆', '_共享记忆'), path.join(projects, 'alpha', '.git'),
  path.join(projects, 'beta', '.git'), path.join(projects, 'gamma'), path.join(projects, 'delta'),
  path.join(projects, 'epsilon'), path.join(projects, 'scratch'),
  // 伞目录项目（2026-12-03）：根不是仓库，下面三个子仓各自独立
  path.join(projects, 'grape', 'grape-ui', '.git'),
  path.join(projects, 'grape', 'grape-service', '.git'),
  path.join(projects, 'grape', 'grape-algo', '.git')]) {
  fs.mkdirSync(d, { recursive: true });
}
fs.writeFileSync(path.join(projects, 'delta', 'package.json'), '{}\n', 'utf8');   // 有工程标志、但没登记

const write = (p, s) => { fs.writeFileSync(p, s, 'utf8'); };
const read = (p) => fs.readFileSync(p, 'utf8');

// 场景 json：拿真实的 code-dev.json 当底稿，面板已有主会话 + pin 指向 alpha
const scen = JSON.parse(read(path.join(REAL_SCEN, 'code-dev.json')));
const panel = scen.panels.find((p) => p.type === 'harness');
panel.sessionId = 'session-MAIN';          // 主会话：整个自检里它都不该变
panel.sessionTitle = '胡闹的大肥鱼';
panel.pinTarget = ['alpha', '程序开发'];
const MAIN_SID = panel.sessionId;
const MAIN_TITLE = panel.sessionTitle;
const gitPanel = scen.panels.find((p) => p.type === 'git');
gitPanel.repo = path.join(projects, 'alpha');
write(path.join(scenDir, 'code-dev.json'), JSON.stringify(scen, null, 2) + '\n');

// 定位卡与索引：用真实文件（能顺带验证正则对真实排版有效）
fs.copyFileSync(path.join(REAL_SCEN, 'code-dev-context.md'), path.join(scenDir, 'code-dev-context.md'));
fs.copyFileSync(path.join(REAL_SCEN, '_场景身份索引.md'), path.join(scenDir, '_场景身份索引.md'));

// 会话夹具：alpha 有两条（一条旧标题）、beta 一条、beta 另有一条已归档
const sessDir = path.join(dshHome, 'storages', 'session_projcache', 'sessions');
const mkSession = (id, cwd, title, createdAt) => write(path.join(sessDir, id + '.json'), JSON.stringify({
  version: 1,
  record: {
    identity: { formatVersion: 4, createdAt: createdAt, cwd: cwd },
    rows: { title: { ver: 1, seq: 1, val: title } }
  }
}));
mkSession('session-A', path.join(projects, 'alpha'), 'alpha', 1000);
mkSession('session-OLD', path.join(projects, 'alpha'), 'alpha-old', 2000);
mkSession('session-B', path.join(projects, 'beta'), 'beta', 3000);
mkSession('session-ARCH', path.join(projects, 'beta'), 'beta', 4000);
mkSession('session-E', path.join(projects, 'epsilon'), '', 5000);   // 无标题会话（引擎里叫「无标题」）
mkSession('session-S', path.join(projects, 'scratch'), 'scratch', 6000);   // 只存在于"工作区"、不是项目

write(path.join(dshHome, 'storages', 'workspace.json'), JSON.stringify({
  global: { archivedSessionIds: ['session-ARCH'] },
  tables: {
    workspaces: {
      'ws-alpha': { path: path.join(projects, 'alpha'), title: 'alpha', sessionIds: ['session-A', 'session-OLD'] },
      'ws-beta': { path: path.join(projects, 'beta'), title: 'beta', sessionIds: ['session-B', 'session-ARCH'] },
      // 一个"不是项目"的工作区（没有工程标志、也没登记）：以前会进下拉，等于把别人的会话钉上来
      'ws-scratch': { path: path.join(projects, 'scratch'), title: 'scratch', sessionIds: ['session-S'] }
    }
  }
}, null, 2));

write(path.join(dshHome, '场景记忆', '_共享记忆', '项目.json'), JSON.stringify({
  projects: [
    { name: 'alpha', paths: [path.join(projects, 'alpha')], owner: '程序开发', status: 'active' },
    { name: 'beta', paths: [path.join(projects, 'beta')], owner: '程序开发', status: 'active' },
    { name: 'gamma', paths: [path.join(projects, 'gamma')], owner: '程序开发', status: 'active' },
    { name: 'epsilon', paths: [path.join(projects, 'epsilon')], owner: '程序开发', status: 'active' },
    { name: 'grape', paths: [path.join(projects, 'grape')], owner: '程序开发', status: 'active' },
    { name: '别场景的项目', paths: [path.join(projects, 'beta')], owner: 'B站', status: 'active' }
  ]
}, null, 2));

const fsx = {
  readText: (p) => { try { return fs.readFileSync(p, 'utf8'); } catch (e) { return null; } },
  writeText: (p, t) => { fs.writeFileSync(p, t, 'utf8'); },
  exists: (p) => { try { return fs.existsSync(p); } catch (e) { return false; } },
  readDir: (p) => { try { return fs.readdirSync(p); } catch (e) { return []; } },
  isDir: (p) => { try { return fs.statSync(p).isDirectory(); } catch (e) { return false; } }
};
const svc = PS.createService({ scenariosDir: scenDir, dshHome: dshHome, fsx });

// ---------- 1) 对象定位 / 定点改写 ----------
console.log('\n[1] 场景 json 定点改写');
const realText = read(path.join(REAL_SCEN, 'code-dev.json'));
const range = PS.findObjectRangeById(realText, 'cd-ai');
ok(!!range, '能在真实 code-dev.json 里定位到 cd-ai 对象');
ok(range && realText.slice(range.start, range.end + 1).indexOf('"cd-ai"') > 0, '定位范围确实包含 "cd-ai"');

const multi = JSON.stringify({
  panels: [
    { id: 'p1', type: 'harness', sessionId: 's1', sessionTitle: 't1', pinTarget: ['t1'] },
    { id: 'p2', type: 'harness', sessionId: 's2', sessionTitle: 't2', pinTarget: ['t2'] },
    { id: 'g1', type: 'git', repo: 'D:\\old\\repo' }
  ]
}, null, 2) + '\n';
const pm = PS.patchScenario(multi, {
  panelId: 'p2', projectName: 't9', sceneName: 'scene-x',
  gitRoot: 'D:\\new\\repo', isGit: () => true
});
ok(pm.ok, '多 harness 面板场景可改写', pm.err);
const pmj = JSON.parse(pm.text);
ok(pmj.panels[0].sessionId === 's1' && pmj.panels[0].pinTarget[0] === 't1', '非目标面板一个字节不动');
ok(pmj.panels[1].pinTarget[0] === 't9' && pmj.panels[1].pinTarget[1] === 'scene-x', '目标面板 pinTarget → t9 / scene-x');
ok(pmj.panels[1].sessionId === 's2' && pmj.panels[1].sessionTitle === 't2', '★ 目标面板的会话字段没被动（s2 / t2）');
ok(pmj.panels[2].repo === 'D:\\new\\repo', 'Git 面板跟着换仓库');
ok(pm.text.indexOf('"pinTarget": ["t9", "scene-x"]') > 0, 'pinTarget 仍保持行内写法（没有整文件重排）');

const noGit = PS.patchScenario(multi, {
  panelId: 'p1', projectName: 't1', sceneName: 'scene-x',
  gitRoot: 'D:\\nongit', isGit: () => false
});
ok(noGit.ok && JSON.parse(noGit.text).panels[2].repo === 'D:\\old\\repo', '非 git 项目不动 Git 面板');
ok(noGit.warnings.some((w) => w.indexOf('不是 git 仓库') >= 0), '并给出 warnings（不静默）');

const noKey = PS.patchScenario(JSON.stringify({ panels: [{ id: 'x', type: 'harness', sessionId: 's' }] }, null, 2), {
  panelId: 'x', projectName: 'n', sceneName: 'n', gitRoot: 'D:\\x', isGit: () => true
});
ok(!noKey.ok && /没有 "pinTarget"/.test(noKey.err), '面板缺 pinTarget 字段时拒绝写入（不写半个配置）');

// ---------- 2) 文档同步 ----------
console.log('\n[2] 定位卡 / 场景索引同步（只改项目定位，不动会话 id）');
const card0 = read(path.join(scenDir, 'code-dev-context.md'));
const card1 = PS.patchContextCard(card0, { name: 'beta' });
ok(card1.changed, '定位卡：「当前项目」行命中并改写');
ok(/当前项目（pinTarget 首项）\s*\|\s*`beta`/.test(card1.text), '定位卡：当前项目 → beta');
ok(card1.text.indexOf('（换项目**只改这一行**，会话不动）') > 0, '定位卡：行尾说明没被吃掉（局部替换，不是整行重写）');
// 会话 id 行必须原样：先从原文抠出旧值，再断言改写后还是它
const sid0 = (card0.match(/会话 id\s*\|\s*`([^`]*)`/) || [])[1] || '(没有这一行)';
const sid1 = (card1.text.match(/会话 id\s*\|\s*`([^`]*)`/) || [])[1] || '(没有这一行)';
ok(sid0 === sid1, '★ 定位卡里的会话 id 没被改写（' + sid0 + '）');

const idx0 = read(path.join(scenDir, '_场景身份索引.md'));
const idx1 = PS.patchIdentityIndex(idx0, { sceneId: 'code-dev', panelId: 'cd-ai', name: 'beta' });
ok(idx1.changed && /\| `code-dev` \| `cd-ai` \|[^|]*\| beta \|/.test(idx1.text), '索引表：code-dev 行的「会话名」→ beta');
ok(idx1.text.indexOf('| `memory` |') > 0, '索引表：其它场景行原样保留');
const idRow0 = (idx0.split(/\r?\n/).find((l) => l.indexOf('`cd-ai`') >= 0) || '');
const idRow1 = (idx1.text.split(/\r?\n/).find((l) => l.indexOf('`cd-ai`') >= 0) || '');
const idCellCol5 = (row) => (row.split('|')[5] || '').trim();
ok(idCellCol5(idRow0) === idCellCol5(idRow1), '★ 索引表里的会话 id 列没被改写（' + idCellCol5(idRow0) + '）');

// 多 AI 面板场景（同场景两块 AI 面板）：必须按面板 id 命中，不许改错那条
const idxTwo = '| `code-dev` | `cd-ai` | AI·项目 | alpha | `session-A` | `scenarios\\code-dev-context.md` | code-dev |\r\n'
  + '| `code-dev` | `cd-ai-2` | AI·第二视图 | 第二会话 | `session-H` | `scenarios\\code-dev-context.md` | code-dev |\r\n';
const idx3 = PS.patchIdentityIndex(idxTwo, { sceneId: 'code-dev', panelId: 'cd-ai-2', name: 'beta' });
ok(idx3.changed, '索引表·双面板：按面板 id 命中 cd-ai-2');
ok(/\| `cd-ai-2` \| AI·第二视图 \| beta \| `session-H` \|/.test(idx3.text), '索引表·双面板：cd-ai-2 的会话名换了、id 没换');
ok(/\| `cd-ai` \| AI·项目 \| alpha \| `session-A` \|/.test(idx3.text), '索引表·双面板：cd-ai 行不动');
const idx4 = PS.patchIdentityIndex(idxTwo, { sceneId: 'code-dev', panelId: 'cd-ai-x', name: 'z' });
ok(!idx4.changed && idx4.notes.some((n) => n.indexOf('cd-ai-x') >= 0), '索引表·双面板：对不上面板就报错不写（不静默改错行）');

// ---------- 3) 项目列表 ----------
console.log('\n[3] 项目列表');
const list1 = svc.list('code-dev', 'cd-ai');
ok(list1.ok, 'list 返回 ok', list1.err);
const names = (list1.projects || []).map((p) => p.name);
ok(names.indexOf('gamma') >= 0, 'gamma（已登记、无会话）也在列表里（现在可以切）');
ok(names.indexOf('别场景的项目') < 0, '别的场景（owner=B站）的项目不进本场景');
const alpha = list1.projects.find((p) => p.name === 'alpha');
const gamma = list1.projects.find((p) => p.name === 'gamma');
ok(alpha && alpha.current, '★ 当前项目按 pinTarget 首项认（alpha 命中）');
ok(alpha && alpha.sessionTitle === '胡闹的大肥鱼', 'alpha 的展示会话 = 主会话（不是项目自己的旧会话）');
ok(gamma && gamma.hasSession === false, 'gamma 标记为无独立会话（只影响显示，不影响能否切）');
const delta = list1.projects.find((p) => p.name === 'delta');
ok(delta && delta.discovered === true && delta.registered === false, 'delta（同级目录 + package.json）被扫出来，标记未登记');
ok(!list1.projects.find((p) => p.name === 'scratch'), '只有工作区、没有工程标志的目录不进下拉');

// ---------- 4) 切换（含切回） ----------
console.log('\n[4] 切换项目（核心：会话不动）');
const beforeSid = JSON.parse(read(path.join(scenDir, 'code-dev.json'))).panels.find((p) => p.id === 'cd-ai').sessionId;
const cardSidBefore = (read(path.join(scenDir, 'code-dev-context.md')).match(/会话 id\s*\|\s*`([^`]*)`/) || [])[1] || '';

const sw1 = svc.switchTo('code-dev', 'cd-ai', path.join(projects, 'beta'));
ok(sw1.ok, '切到 beta 成功', sw1.err);
ok(sw1.sessionUnchanged === true && sw1.panel.sessionId === MAIN_SID, '★ 返回里明说会话没换，且仍是主会话');
const scenAfter = JSON.parse(read(path.join(scenDir, 'code-dev.json')));
const afterPanel = scenAfter.panels.find((p) => p.id === 'cd-ai');
ok(afterPanel.sessionId === beforeSid && afterPanel.sessionTitle === MAIN_TITLE, '★ 场景 json：sessionId / sessionTitle 一个字节没动');
ok(afterPanel.pinTarget[0] === 'beta' && afterPanel.pinTarget[1] === '程序开发', '场景 json：pinTarget → beta / 程序开发');
ok(scenAfter.panels.find((p) => p.type === 'git').repo === path.join(projects, 'beta'), '场景 json：Git 仓库 → beta');
ok(read(path.join(scenDir, 'code-dev-context.md')).indexOf('`beta`') > 0, '定位卡已回写当前项目');
const cardSidAfter = (read(path.join(scenDir, 'code-dev-context.md')).match(/会话 id\s*\|\s*`([^`]*)`/) || [])[1] || '';
ok(cardSidAfter === cardSidBefore, '★ 定位卡的会话 id 切前切后一致（' + cardSidBefore + '）');
const idxText = read(path.join(scenDir, '_场景身份索引.md'));
ok(idxText.indexOf('| beta |') > 0, '索引表已回写会话名（= pinTarget 名称）');
ok((idxText.match(/\r\n/g) || []).length === (idxText.match(/\n/g) || []).length, '索引表行尾保持 CRLF（没有整篇变 LF）');

const sw2 = svc.switchTo('code-dev', 'cd-ai', path.join(projects, 'alpha'));
ok(sw2.ok, '切回 alpha 成功', sw2.err);
const backPanel = JSON.parse(read(path.join(scenDir, 'code-dev.json'))).panels.find((p) => p.id === 'cd-ai');
ok(backPanel.sessionId === MAIN_SID && backPanel.pinTarget[0] === 'alpha', '切回：pin 回 alpha，会话仍不动');
ok(JSON.parse(read(path.join(scenDir, 'code-dev.json'))).panels.find((p) => p.type === 'git').repo === path.join(projects, 'alpha'),
  '切回后 Git 仓库也回到 alpha');

// ★ 新语义的关键收益：没独立会话的项目照样能切（以前这里会 needOnboard 拒绝）
const sw3 = svc.switchTo('code-dev', 'cd-ai', path.join(projects, 'gamma'));
ok(sw3.ok, 'gamma 没有独立会话也能切（不再 needOnboard）', sw3.err);
ok(JSON.parse(read(path.join(scenDir, 'code-dev.json'))).panels.find((p) => p.id === 'cd-ai').pinTarget[0] === 'gamma', 'gamma 的 pinTarget 已写入');

const sw4 = svc.switchTo('code-dev', 'cd-ai', path.join(projects, '不存在'));
ok(!sw4.ok && /没有这个目录/.test(sw4.err), '不存在的目录 → 明确报错');

const sw5 = svc.switchTo('code-dev', 'cd-ai', path.join(projects, 'delta'));
ok(!sw5.ok && sw5.needOnboard, 'delta 未登记 → needOnboard（交给主进程自动跑接入脚本）');

const sw6 = svc.switchTo('code-dev', 'cd-ai', path.join(projects, 'epsilon'));
ok(sw6.ok, 'epsilon 只有无标题会话也能切（只换 pin，不依赖会话）', sw6.err);

// 最后一条总账：从 fixture 起点切到现在，会话字段全程没变过
const finalPanel = JSON.parse(read(path.join(scenDir, 'code-dev.json'))).panels.find((p) => p.id === 'cd-ai');
ok(finalPanel.sessionId === MAIN_SID && finalPanel.sessionTitle === MAIN_TITLE, '★ 全流程走完，主会话仍是 ' + MAIN_SID);

// ---------- 5) 项目登记 CRUD（2026-11-30）----------
// 以前改名 / 别名 / 路径 / 取消登记只能手改 项目.json；这里逐条核「能改、改得干净、危险动作不误伤」。
console.log('\n[5] 项目登记 CRUD');
const regFile = path.join(dshHome, '场景记忆', '_共享记忆', '项目.json');
const regOf = () => JSON.parse(read(regFile));
const panelOf = () => JSON.parse(read(path.join(scenDir, 'code-dev.json'))).panels.find((p) => p.id === 'cd-ai');

// 先把当前项目切回 alpha：改名 / 取消登记要看的就是「当前项目」那条 pin
const swBack = svc.switchTo('code-dev', 'cd-ai', path.join(projects, 'alpha'));
ok(swBack.ok, 'CRUD 前先切回 alpha（当前项目）', swBack.err);

const sv = svc.saveProject({ root: path.join(projects, 'alpha'), name: 'alpha-新名', aliases: '甲，乙；alpha-新名', owner: '程序开发' });
ok(sv.ok, '改名 + 别名保存成功', sv.err);
ok(sv.ok && JSON.stringify(sv.project.aliases) === JSON.stringify(['甲', '乙']), '别名拆开去重、去掉和名字重复的');
ok(regOf().projects.some((p) => p.name === 'alpha-新名'), '项目.json 里的名字已改');
ok(panelOf().pinTarget[0] === 'alpha-新名', '★ 场景里的 pinTarget 跟着改名');
ok(panelOf().sessionId === MAIN_SID && panelOf().sessionTitle === MAIN_TITLE, '★ 改名没有碰会话字段');

const dup = svc.saveProject({ root: path.join(projects, 'alpha'), name: 'beta' });
ok(!dup.ok && /已经是另一个项目/.test(dup.err), '改成别人的名字 → 拒绝（pinTarget 按名字认项目）');
const badSep = svc.saveProject({ root: path.join(projects, 'alpha'), name: 'a/b' });
ok(!badSep.ok, '名字带路径分隔符 → 拒绝');
const badPath = svc.saveProject({ root: path.join(projects, 'alpha'), path: path.join(projects, '不存在') });
ok(!badPath.ok && /不存在/.test(badPath.err), '改到不存在的目录 → 拒绝');
const dupPath = svc.saveProject({ root: path.join(projects, 'alpha'), path: path.join(projects, 'beta') });
ok(!dupPath.ok && /已经登记给/.test(dupPath.err), '改到别的项目的目录 → 拒绝');
const ghost = svc.saveProject({ root: path.join(projects, '无此项目'), name: 'x' });
ok(!ghost.ok && /没有这个目录/.test(ghost.err), '未登记的目录不能从这条路过（要走「＋ 接入新项目…」）');

// 别名也要能当定位：改名时旧别名一并重指到新名字
const viaAlias = svc.list('code-dev', 'cd-ai');
ok(viaAlias.projects.some((p) => p.name === 'alpha-新名' && p.aliases.indexOf('甲') >= 0), '列表带出新名字与新别名');

const un = svc.unregister({ root: path.join(projects, 'alpha') });
ok(un.ok, '取消登记成功', un.err);
ok(!regOf().projects.some((p) => p.name === 'alpha-新名'), '项目.json 里已没有这一项');
ok(JSON.stringify(panelOf().pinTarget) === '[]', '★ 当前项目的 pinTarget 被清空（不留失效定位）');
ok(un.cleared.indexOf('code-dev') >= 0, '返回哪些场景被清了定位');
ok(fs.existsSync(path.join(projects, 'alpha')), '只删登记：磁盘目录还在');

// ---------- 6) 伞目录项目：子仓识别 / 未选不硬切 / 选完记住（2026-12-03）----------
console.log('\n[6] 伞目录项目：子仓识别 / 未选不硬切 / 选完记住');
const grapeRoot = path.join(projects, 'grape');
const grapeUi = path.join(grapeRoot, 'grape-ui');
const gitRepoOf = () => JSON.parse(read(path.join(scenDir, 'code-dev.json'))).panels.find((p) => p.id === 'cd-git').repo;

const listG = svc.list('code-dev', 'cd-ai');
const itemG = (listG.projects || []).filter((p) => p.name === 'grape')[0];
ok(!!itemG, 'grape 在项目列表里');
ok(itemG && itemG.gitRepos.length === 3, '根不是仓库时认出一级子仓 3 个', itemG && JSON.stringify(itemG.gitRepos));
ok(itemG && !itemG.gitRepo, '没选过 ⇒ gitRepo 为空（不瞎猜）');

const itemBeta = (listG.projects || []).filter((p) => p.name === 'beta')[0];
ok(itemBeta && itemBeta.gitRepos.length === 1 && itemBeta.gitRepo === path.join(projects, 'beta'),
  '普通项目（根是仓库）仍用根，不受影响');

const swG = svc.switchTo('code-dev', 'cd-ai', grapeRoot);
ok(swG.ok, '切到 grape 成功', swG.err);
ok(swG.ok && !swG.git.changed, '多仓未选 ⇒ 不硬切 Git 面板');
ok(swG.ok && JSON.stringify(panelOf().pinTarget) === '["grape","程序开发"]', 'pinTarget 指向 grape');
ok(panelOf().sessionId === MAIN_SID && panelOf().sessionTitle === MAIN_TITLE, '★ 切 grape 会话字段没动');
ok(swG.ok && (swG.warnings || []).some((w) => /还没选用哪个/.test(String(w))), 'warnings 说明「有 3 个仓，还没选用哪个」');
ok(gitRepoOf() === path.join(projects, 'alpha'), 'Git 仍指向 alpha（不假装切好）');
ok(swG.ok && swG.git.repos.length === 3, '返回里带 3 个候选仓，界面能画选择器');

const setR = svc.setGitRepo('code-dev', 'cd-ai', grapeUi);
ok(setR.ok, '在面板里选中 grape-ui 成功', setR.err);
ok(gitRepoOf() === grapeUi, '场景 Git 面板 → grape-ui');
ok((regOf().projects.filter((p) => p.name === 'grape')[0] || {}).gitRepo === grapeUi, '项目.json 记住 grape 用 grape-ui');
ok(setR.ok && setR.written.length === 2, '两处都写了（场景 json + 项目.json）');

const swG2 = svc.switchTo('code-dev', 'cd-ai', grapeRoot);
ok(swG2.ok && swG2.git.changed && swG2.git.root === grapeUi, '再切 grape ⇒ Git 自动跟记住的 grape-ui');
ok(gitRepoOf() === grapeUi, '面板 repo 保持 grape-ui');

svc.switchTo('code-dev', 'cd-ai', path.join(projects, 'beta'));
const swG3 = svc.switchTo('code-dev', 'cd-ai', grapeRoot);
ok(swG3.ok && swG3.git.changed && swG3.git.root === grapeUi, '切走再切回仍记得 grape-ui');
ok(panelOf().sessionId === MAIN_SID, '★ 多仓来回切，会话仍不动');

const badRepo = svc.setGitRepo('code-dev', 'cd-ai', path.join(projects, 'alpha'));
ok(!badRepo.ok && /不是当前项目/.test(badRepo.err), '不属于当前项目的仓 → 拒绝（不信界面传的路径）', badRepo.err);

// ---------- 输出 ----------
console.log('\n结果：' + pass + ' 通过，' + fail + ' 失败');
console.log('（临时目录：' + tmp + '）');
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* 删不掉不影响结论 */ }
process.exit(fail ? 1 : 0);
