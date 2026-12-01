// @功能台 {"name":"桌宠身体（dsh-pet）","group":"桌宠","freq":"偶尔","plain":"检查 / 安装桌面身体 dsh-pet 的源码、依赖、素材与 Electron；不启动进程","why":"身体归壳托管，源码与依赖在 源码照搬\\桌宠\\dsh-pet；换机器或升级时用这条补齐，别手拷 node_modules","label":"体检"}
// pet-body.mjs（2026-11-27）—— dsh-pet 源码 / 依赖 / 素材的安装与体检（只读写文件，不启动进程）
//
// 为什么单独一个工具：壳负责「拉进程」（外壳\pet-process.js），这里负责「把要跑的东西摆好」——
//   源码从 npm 包落盘、生产依赖用 npm 装、素材（assets\webm 等）跟着包走。
//   换机器 / 升级 dsh-pet / 体检不过时跑它，别手拷 node_modules（那是本机产物，不入库）。
//   桌宠层的路由与派活不在这里：那是 工具\pet.mjs（人格层），两件事别混。
//
// 用法：
//   node 12-源码照搬\工具\pet-body.mjs check [--json]                    # 体检：源码 / 版本 / 依赖 / 素材 / Node / Electron / 配置
//   node 12-源码照搬\工具\pet-body.mjs install [--version 0.4.9] [--force] # 从 npmmirror 取包 → 解压 → 装生产依赖
//   node 12-源码照搬\工具\pet-body.mjs status [--json]                   # 读 standalone-runtime.json + /health（不启动）
//   node 12-源码照搬\工具\pet-body.mjs version                           # 打印上游与本地版本
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);                    // 12-源码照搬
const VENDOR = path.join(ROOT, '桌宠', 'dsh-pet');
const PATCH = path.join(ROOT, '桌宠', 'patch', 'workbench-menu.mjs');
const DSH_HOME = process.env.DSH_CUSTOMER_HOME || process.env.DSH_HOME || path.join(ROOT, '引擎数据', '.dsh');
const MACHINE = path.join(DSH_HOME, '机器配置.json');
const DEFAULT_VERSION = '0.4.9';

const argv = process.argv.slice(2);
const JSON_OUT = argv.includes('--json');
const CMDS = new Set(['check', 'install', 'status', 'version']);
const cmd = argv.find((a) => CMDS.has(a)) || 'check';
const flag = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : def;
};

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
}

function machineValue(key, def) {
  const j = readJson(MACHINE) || {};
  return j[key] !== undefined ? j[key] : def;
}

function nodeExe() {
  const env = process.env.DSH_NODE || '';
  if (env && fs.existsSync(env)) return env;
  const cfg = String(machineValue('nodeExe', '') || '');
  if (cfg && fs.existsSync(cfg)) return cfg;
  return process.execPath;
}

function electronExeOf() {
  const dist = path.join(ROOT, '外壳', 'node_modules', 'electron', 'dist');
  if (process.platform === 'win32') return path.join(dist, 'electron.exe');
  if (process.platform === 'darwin') return path.join(dist, 'Electron.app', 'Contents', 'MacOS', 'Electron');
  return path.join(dist, 'electron');
}

function getJson(url, timeoutMs = 2500) {
  return new Promise((resolve) => {
    let parsed;
    try { parsed = new URL(url); } catch (e) { resolve({ ok: false, error: 'bad-url' }); return; }
    const req = http.request({ hostname: parsed.hostname, port: parsed.port, path: parsed.pathname + parsed.search, method: 'GET' }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { json = null; }
        resolve({ ok: res.statusCode === 200, status: res.statusCode, json });
      });
    });
    req.on('error', (e) => resolve({ ok: false, error: String((e && e.message) || e) }));
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    req.end();
  });
}

function pkg() {
  return readJson(path.join(VENDOR, 'package.json')) || {};
}

/** 加载工作台菜单补丁（独立文件，安装/体检共用；补丁幂等）。 */
async function applyMenuPatch(dryRun) {
  if (!fs.existsSync(PATCH)) return { ok: false, changed: false, items: [{ name: '工作台菜单补丁', ok: false, note: '缺补丁：' + PATCH }] };
  const mod = await import(pathToFileURL(PATCH).href + '?t=' + Date.now());
  const fn = mod.applyWorkbenchPatch || (mod.default && mod.default.applyWorkbenchPatch);
  if (typeof fn !== 'function') return { ok: false, changed: false, items: [{ name: '工作台菜单补丁', ok: false, note: '补丁没有导出 applyWorkbenchPatch' }] };
  return fn(VENDOR, { dryRun: !!dryRun });
}

/** 数某目录下匹配的文件数（素材体检用；目录不存在算 0）。 */
function countFiles(dir, re) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isFile() && (!re || re.test(d.name))).length;
  } catch (e) { return 0; }
}

/** 体检（复用 外壳\pet-process.js 的 check：同一份判据，不另写一套）。 */
async function check(jsonOut) {
  const mod = await import(pathToFileURL(path.join(ROOT, '外壳', 'pet-process.js')).href);
  const svcMod = mod.default || mod;
  const svc = svcMod.createService({
    vendorDir: VENDOR,
    dshHome: DSH_HOME,
    nodeExe: nodeExe(),
    electronExe: electronExeOf(),
    log: () => {},
  });
  const r = svc.check();
  // 路由段对账：上游 lib 里必须还能找到同一段；找不到说明版本换了、客户端要跟着改
  let routeHit = false;
  try {
    for (const f of fs.readdirSync(path.join(VENDOR, 'lib'))) {
      if (!/\.js$/.test(f)) continue;
      if (fs.readFileSync(path.join(VENDOR, 'lib', f), 'utf8').includes(svcMod.ROUTE_SEGMENT)) { routeHit = true; break; }
    }
  } catch (e) { routeHit = false; }
  const items = r.items.concat([{
    name: '路由段对齐',
    ok: routeHit,
    note: svcMod.ROUTE_SEGMENT + (routeHit ? '（lib 里能找到）' : '（lib 里找不到，检查上游版本）'),
  }]);
  // 工作台菜单补丁：独立模式必须收起 dsh-pet 自带的第二套 AI / 余额 / 待办入口
  let patch = { ok: false, changed: false, items: [] };
  try { patch = await applyMenuPatch(true); } catch (e) { patch = { ok: false, items: [{ name: '工作台菜单补丁', ok: false, note: String((e && e.message) || e) }] }; }
  for (const it of patch.items || []) items.push(it);
  const ok = r.ok && routeHit && patch.ok;
  // 引擎插件模式的兼容声明：只提示，不影响独立模式
  let compat = '';
  const comp = (pkg().dsh || {}).compatibility || {};
  const engineVersion = String(machineValue('engineVersion', '') || '');
  if (comp.dshReleases && engineVersion) {
    compat = comp.dshReleases[engineVersion]
      ? ('引擎 ' + engineVersion + '：' + comp.dshReleases[engineVersion] + '（只在「引擎插件」方式相关）')
      : ('引擎 ' + engineVersion + '：上游未声明（独立模式不受影响）');
  }
  const out = { ok, version: r.version, vendorDir: VENDOR, dshHome: DSH_HOME, routeSegment: svcMod.ROUTE_SEGMENT, compat, items };
  if (jsonOut) { console.log(JSON.stringify(out, null, 2)); return ok; }
  console.log('桌宠身体体检 · dsh-pet' + (r.version ? '@' + r.version : '') + ' · ' + VENDOR);
  for (const it of items) console.log((it.ok ? '✓ ' : '✗ ') + it.name + (it.note ? '：' + it.note : ''));
  if (compat) console.log('- ' + compat);
  console.log(ok ? '✓ 可以跑（壳会在启用桌面身体时自己拉进程）' : '✗ 有 ' + items.filter((i) => !i.ok).length + ' 项不过，按上面的提示补齐');
  return ok;
}

/** 下载 npm 包（npmmirror）→ 解压 → 覆盖源码；再在生产依赖里装一次。 */
async function install(jsonOut) {
  const version = String(flag('--version', DEFAULT_VERSION));
  const force = argv.includes('--force');
  const hasPkg = fs.existsSync(path.join(VENDOR, 'package.json'));
  const hasAssets = countFiles(path.join(VENDOR, 'assets', 'webm'), /\.webm$/i) > 0;
  const hasVersion = String((readJson(path.join(VENDOR, 'package.json')) || {}).version || '') === version;
  // 缺素材 / 版本不对 / 没源码 → 都当「要整份取」，别让 check 一直报缺素材却修不好
  if (hasPkg && hasAssets && hasVersion && !force) {
    console.log('源码已在：' + VENDOR + '（要整份重取加 --force）');
  } else {
    const tmp = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'dsh-pet-'));
    const tgz = path.join(tmp, 'dsh-pet.tgz');
    const url = 'https://registry.npmmirror.com/dsh-pet/-/dsh-pet-' + version + '.tgz';
    console.log('下载 ' + url);
    const res = await fetch(url);
    if (!res.ok) { console.error('✗ 下载失败：HTTP ' + res.status); return false; }
    fs.writeFileSync(tgz, Buffer.from(await res.arrayBuffer()));
    const untar = spawnSync('tar', ['-xzf', tgz, '-C', tmp], { encoding: 'utf8', windowsHide: true });
    if (untar.status !== 0) { console.error('✗ 解压失败：' + String(untar.stderr || '').slice(0, 300)); return false; }
    const src = path.join(tmp, 'package');
    if (!fs.existsSync(path.join(src, 'lib', 'standalone.js'))) { console.error('✗ 包里没有 lib\\standalone.js，版本不对？'); return false; }
    fs.rmSync(VENDOR, { recursive: true, force: true });
    fs.mkdirSync(VENDOR, { recursive: true });
    fs.cpSync(src, VENDOR, { recursive: true });
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log('✓ 源码落盘：dsh-pet@' + version + ' → ' + VENDOR);
  }
  console.log('装生产依赖（npm install --omit=dev）…');
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const r = spawnSync(npm, ['install', '--omit=dev', '--no-audit', '--no-fund', '--loglevel=error'], {
    cwd: VENDOR, encoding: 'utf8', shell: process.platform === 'win32', windowsHide: true, timeout: 10 * 60 * 1000,
  });
  if (r.status !== 0) { console.error('✗ npm install 失败：' + String(r.stderr || r.stdout || '').slice(0, 400)); return false; }
  console.log('✓ 依赖装好：' + path.join(VENDOR, 'node_modules'));
  // npm 包整份覆盖后 runtime 补丁会丢，装完立刻重打（幂等）
  const patch = await applyMenuPatch(false);
  if (!patch.ok) {
    console.error('✗ 工作台菜单补丁失败：' + (patch.items || []).filter((i) => !i.ok).map((i) => i.name + '：' + i.note).join('；'));
    return false;
  }
  console.log('✓ 工作台菜单补丁：' + (patch.changed ? '已应用' : '已是最新'));
  return check(jsonOut);
}

/** 运行状态：只读它写出的 runtime + /health。 */
async function status(jsonOut) {
  const file = path.join(DSH_HOME, 'dsh-pet', 'standalone-runtime.json');
  const j = readJson(file);
  if (!j) {
    if (jsonOut) console.log(JSON.stringify({ running: false, file }, null, 2));
    else console.log('没在跑（没有 ' + file + '）');
    return false;
  }
  let alive = false;
  try { process.kill(Number(j.pid), 0); alive = true; } catch (e) { alive = false; }
  let health = null;
  if (alive) health = await getJson('http://127.0.0.1:' + j.port + '/health');
  // 设置页地址里带 #token=，终端/JSON 输出一律打码（令牌等价登录态）
  const settingsUrl = String(j.settingsUrl || '').replace(/(#token=)[^&]+/i, '$1***');
  const out = {
    running: !!(alive && health && health.ok),
    pid: j.pid, port: j.port, settingsUrl: settingsUrl, pluginRoot: j.pluginRoot,
    health: health && health.json ? health.json : null,
    file,
  };
  if (jsonOut) { console.log(JSON.stringify(out, null, 2)); return out.running; }
  console.log((out.running ? '✓ 在跑' : '✗ 文件在但进程没应答') + '：pid ' + j.pid + ' · 端口 ' + j.port + ' · ' + (j.pluginRoot || ''));
  if (settingsUrl) console.log('  设置页：' + settingsUrl);
  if (out.health) console.log('  ' + JSON.stringify(out.health));
  return out.running;
}

function version() {
  const r = readJson(path.join(VENDOR, 'package.json')) || {};
  console.log('dsh-pet@' + (r.version || '未落盘') + ' · ' + VENDOR);
  console.log('DSH_HOME：' + DSH_HOME);
  return !!r.version;
}

const runner = {
  check: () => check(JSON_OUT),
  install: () => install(JSON_OUT),
  status: () => status(JSON_OUT),
  version: async () => version(),
};
runner[cmd]().then((ok) => { process.exitCode = ok ? 0 : 1; }).catch((e) => {
  console.error('✗ ' + ((e && e.stack) || e));
  process.exitCode = 1;
});
