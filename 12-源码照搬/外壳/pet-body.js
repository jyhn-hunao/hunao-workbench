// pet-body.js（2026-11-20）——dsh-pet 0.4.9 的本机 HTTP 客户端（只借身体，不借大脑）。
//
// 分工：
//   · 状态：主进程算好 6 态 + 任务文案，POST /dsh-pet-7340/work-status；空闲时 DELETE 清外部槽。
//   · 动作：行为导演 POST /dsh-pet-7340/anim?pet=main&surface=desktop 播一个具名动作（不写状态、不占气泡）。
//   · 休息：用户说“歇着吧” → POST /sleep；说“起来吧”/下一条对话 → POST /wake。睡下后 dsh-pet 自己停自动来源，
//     导演也不再点播，避免待机动作把睡姿顶掉。
//   · 说话：需要锁；POST /lock → POST /broadcast → POST /lock/release。锁期间宠物会冻结，所以只做短气泡。
//   · 绝不调用它的 /chat、/whisper、/balance：人格、记忆、余额仍归工作台，避免两套人格/两套账。
//
// 接口口径（dsh-pet API.md / openapi.yaml，2026-11-20 核对）：
//   GET  /state                         读状态（探活；pets.<id> 存在 = 插件已加载）
//   POST /work-status  {state, task}    只接受 thinking/working/result/waiting/success/error
//   DELETE /work-status                 清空外部槽回空闲
//   POST /anim?pet=&surface=desktop {name}  显式点播一个具名动作（行为导演用）
//   POST /position?pet=&surface=desktop {x,y,mode,duration?}  归一化中心坐标，mode=instant|spring|line
//   POST /throw?pet=&surface=desktop {angle?,power?}          抛掷（复用渲染端 startThrow）
//   GET  /pose?pet=                    桌面实况快照 {x,y,facing,updatedAt}
//   POST /environment                 当前城市与天气 {region?, city?, weather?}（fresh=1 强制重查）
//   GET  /playback/<id>?wait=&timeout= 动作播放回执（可挂起等待 ended/failed/cancelled）
//   POST /bubble/clear?pet=&surface=desktop  收起当前说话气泡（幂等）
//   POST /sleep?pet=&surface=desktop    睡下（返回 start/loop/end 三段动画名）
//   POST /wake?pet=&surface=desktop     叫醒（幂等）
//   POST /lock?pet=&surface=desktop     {ttl} → {ok,lockId,petId,expiresAt}
//   POST /broadcast?pet=&surface=desktop&lock=<id>  {text, duration?, anim?, speak?}
//   POST /lock/release?pet=             {lockId}
//
// 两种接法的鉴权不一样（2026-11-27）：
//   · 独立模式（壳托管）：写操作要 x-dsh-pet-token 头，GET 公开；
//   · 引擎插件模式：沿用 ?token= 的旧口径。
// 只监听 127.0.0.1；这里不把端口转发出去，也不把令牌写进日志。
'use strict';

function createClient(opts) {
  const o = opts || {};
  const base = String(o.base || '').replace(/\/+$/, '');
  const pet = String(o.pet || 'main');
  const token = String(o.token || '');
  const mode = String(o.mode || '');
  let available = null;        // null=还没探过 / true / false
  let lastProbeAt = 0;
  let lastState = '';
  let lastTask = '';
  let lastError = '';
  let resting = false;         // dsh-pet 的 sleep 叶子；用户说“歇着吧”后为 true

  function withQuery(path) {
    // 独立模式只认令牌头；query 里的 token 会被它的访问日志看到，能不带就不带
    if (!token || mode === 'standalone') return path;
    const sep = path.indexOf('?') >= 0 ? '&' : '?';
    return path + sep + 'token=' + encodeURIComponent(token);
  }

  // 1. 薄 HTTP：业务失败也是 200，所以只把网络/协议错误当异常；业务结论看 json.ok / json.reason
  //    令牌：头一律带（独立模式只认 x-dsh-pet-token）；?token= 只在引擎插件模式追加，免得多一份日志痕迹。
  async function request(method, path, body, timeoutMs) {
    if (!base) return { status: 0, ok: false, error: 'no-base' };
    try {
      const headers = {};
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (token) headers['x-dsh-pet-token'] = token;
      const res = await fetch(base + withQuery(path), {
        method: method,
        headers: Object.keys(headers).length ? headers : undefined,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs || 3000),
      });
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
      if (res.status === 200 && json && json.ok === false) {
        return { status: res.status, ok: false, json: json, text: text, reason: String(json.reason || json.message || '') };
      }
      return { status: res.status, ok: res.ok, json: json, text: text };
    } catch (e) {
      return { status: 0, ok: false, error: String((e && e.message) || e) };
    }
  }

  // 2. 探活：GET /state；有 sections = 插件路由已挂（/state 的 pets 只列「有活动数据」的宠物，
  //    刚起来/刚重载时可能是空对象，不能拿 pets[pet] 判定插件在不在）
  async function probe(force) {
    if (!force && available !== null && Date.now() - lastProbeAt < 60000) return available;
    lastProbeAt = Date.now();
    const r = await request('GET', '/state', undefined, 2500);
    if (r.status !== 200 || !r.json || !r.json.sections) {
      available = false;
      lastError = r.error || (r.status ? ('HTTP ' + r.status + (r.json ? '' : ' 非 JSON')) : 'no-state');
      return available;
    }
    available = true;
    lastError = '';
    // sleep 叶子由 /sleep、/wake 或右键菜单写；探活时顺手同步，避免壳里记的休息态和身体不一致。
    const leaf = r.json.pets && r.json.pets[pet] && r.json.pets[pet].sleep;
    if (leaf && leaf.data) resting = !!leaf.data.sleeping;
    return available;
  }

  // 3. 推状态：相同 state+task 不重复写；idle 用 DELETE 清外部槽
  async function push(state, task) {
    const s = String(state || 'idle');
    const t = String(task || '');
    if (!base) return { ok: false, reason: 'no-base' };
    if (await probe(false) === false) return { ok: false, reason: 'not-available', error: lastError };

    if (s === 'idle') {
      if (lastState === 'idle') return { ok: true, skipped: true };
      const r = await request('DELETE', '/work-status', undefined, 2500);
      if (r.status === 204 || r.ok) {
        lastState = 'idle';
        lastTask = '';
        return { ok: true };
      }
      return { ok: false, reason: r.reason || r.error || ('HTTP ' + r.status) };
    }

    if (s === lastState && t === lastTask) return { ok: true, skipped: true };
    const r = await request('POST', '/work-status', { state: s, task: t || null }, 2500);
    if (r.status === 200 && (!r.json || r.json.ok !== false)) {
      lastState = s;
      lastTask = t;
      return { ok: true };
    }
    return { ok: false, reason: r.reason || r.error || ('HTTP ' + r.status) };
  }

  // 4. 说一句：只搬运文本，不生成；锁 30 秒，播完即放。失败不抛，交给调用方决定要不要提示。
  async function say(text, sayOpts) {
    const so = sayOpts || {};
    const t = String(text || '').trim();
    if (!t) return { ok: false, reason: 'empty-text' };
    if (await probe(false) === false) return { ok: false, reason: 'not-available', error: lastError };
    // /lock 会把睡姿叫醒；休息期间自动来源的气泡一律不取锁（对话入口已在投递前 wake）。
    if (resting) return { ok: false, reason: 'resting' };

    const lock = await request('POST', '/lock?pet=' + encodeURIComponent(pet) + '&surface=desktop', { ttl: 30000 }, 3000);
    if (lock.status !== 200 || !lock.json || !lock.json.lockId) {
      return { ok: false, reason: lock.reason || lock.error || 'lock-failed' };
    }
    const lockId = String(lock.json.lockId);
    try {
      const r = await request(
        'POST',
        '/broadcast?pet=' + encodeURIComponent(pet) + '&surface=desktop&lock=' + encodeURIComponent(lockId),
        { text: t, duration: Number(so.duration) || 10000, anim: so.anim !== false, speak: !!so.speak },
        3000
      );
      const ok = r.status === 200 && (!r.json || r.json.ok !== false);
      if (ok) resting = false;        // 取锁时 dsh-pet 已经把它叫醒，壳里别再记成睡着的
      return { ok: ok, reason: r.reason || r.error || '' };
    } finally {
      await request('POST', '/lock/release?pet=' + encodeURIComponent(pet), { lockId: lockId }, 2500);
    }
  }

  // 4.1 点播一个动作（行为导演用）：POST /anim 是 dsh-pet 的显式动作入口，
  //      只换一段动画、不写 work-status、不占气泡；名字不在它的动画池里会失败，调用方按 reason 记日志。
  async function anim(name) {
    const n = String(name || '').trim();
    if (!n) return { ok: false, reason: 'empty-anim' };
    if (await probe(false) === false) return { ok: false, reason: 'not-available', error: lastError };
    if (resting) return { ok: false, reason: 'resting' };
    const r = await request(
      'POST',
      '/anim?pet=' + encodeURIComponent(pet) + '&surface=desktop',
      { name: n },
      3000
    );
    return {
      ok: r.status === 200 && (!r.json || r.json.ok !== false),
      reason: r.reason || r.error || ('HTTP ' + r.status),
      playbackId: r.json && r.json.playbackId,
    };
  }

  // 4.1.1 位置：x/y 是宠物中心的归一化坐标（0~1），mode 必填 instant / spring / line；
  //       line 模式另需 duration（毫秒，0 = 立即到位）。越界由 dsh-pet 夹取，回实际生效值。
  async function position(x, y, mode, duration) {
    const m = String(mode || 'spring');
    if (['instant', 'spring', 'line'].indexOf(m) < 0) return { ok: false, reason: 'bad-mode', message: 'mode 必须是 instant / spring / line' };
    const nx = Number(x);
    const ny = Number(y);
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return { ok: false, reason: 'bad-request', message: 'x / y 必须是数字（归一化 0~1）' };
    if (await probe(false) === false) return { ok: false, reason: 'not-available', error: lastError };
    const body = { x: nx, y: ny, mode: m };
    if (m === 'line') body.duration = Math.max(0, Number(duration) || 0);
    const r = await request('POST', '/position?pet=' + encodeURIComponent(pet) + '&surface=desktop', body, 3000);
    const ok = r.status === 200 && (!r.json || r.json.ok !== false);
    return {
      ok: ok,
      x: r.json && Number.isFinite(Number(r.json.x)) ? Number(r.json.x) : null,
      y: r.json && Number.isFinite(Number(r.json.y)) ? Number(r.json.y) : null,
      reason: r.reason || r.error || ('HTTP ' + r.status),
    };
  }

  // 4.1.2 抛掷：角度与力度都可选，缺省由 dsh-pet 的 decideThrow 给默认。
  async function throwPet(angle, power) {
    if (await probe(false) === false) return { ok: false, reason: 'not-available', error: lastError };
    const body = {};
    if (angle !== undefined) body.angle = Number(angle);
    if (power !== undefined) body.power = Number(power);
    const r = await request('POST', '/throw?pet=' + encodeURIComponent(pet) + '&surface=desktop', body, 3000);
    return { ok: r.status === 200 && (!r.json || r.json.ok !== false), reason: r.reason || r.error || ('HTTP ' + r.status) };
  }

  // 4.1.3 实况：读桌面端上报的最近位置与朝向；桌面端没起来时 dsh-pet 回 pose-unavailable。
  async function pose() {
    const r = await request('GET', '/pose?pet=' + encodeURIComponent(pet), undefined, 2500);
    const json = r.json || null;
    const ok = r.status === 200 && !!json && json.ok !== false;
    return {
      ok: ok,
      pose: ok ? { x: json.x, y: json.y, facing: json.facing, updatedAt: json.updatedAt } : null,
      reason: r.reason || r.error || ('HTTP ' + r.status),
    };
  }

  // 4.1.4 本体状态：把 /state + /pose + 探活拼成一行，给对话注入 / body_status 用。
  //       位置只报九宫格区域，不报精确 x/y，避免待机走位让每轮文本都变。
  function zoneOf(x, y) {
    const h = x < 0.33 ? '左' : x > 0.67 ? '右' : '中';
    const v = y < 0.33 ? '上' : y > 0.67 ? '下' : '中';
    return v + h === '中中' ? '中间' : v + h;
  }

  async function status() {
    const online = await probe(true);
    if (online === false) {
      return { ok: false, online: false, pet: pet, mode: String(o.mode || ''), reason: lastError || 'not-available', line: '【身体】桌面身体没开' };
    }
    const st = await request('GET', '/state', undefined, 2500);
    const json = st.json || {};
    const p = (json.pets && json.pets[pet]) || {};
    const leaf = function (name) { return (p[name] && p[name].data) || null; };
    const sleep = leaf('sleep');
    const anim = leaf('anim');
    const say = leaf('say');
    const work = (json.sections && json.sections.workStatus && json.sections.workStatus.data) || null;
    const ps = await pose();
    const sleeping = !!(sleep && sleep.sleeping);
    const animName = anim && anim.name ? String(anim.name) : '';
    const sayText = say && say.text ? String(say.text) : '';
    const workState = work && work.state ? String(work.state) : '';
    const workTask = work && work.task ? String(work.task) : '';
    const where = ps.ok && ps.pose ? zoneOf(Number(ps.pose.x), Number(ps.pose.y)) : '';
    const line = '【身体】桌面身体在线' + (sleeping ? '，正在睡' : '，醒着')
      + (where ? '，位置' + where : '')
      + (animName ? '，动作「' + animName + '」' : '')
      + (workState ? '，工作状态 ' + workState + (workTask ? '：' + workTask : '') : '')
      + '。';
    return {
      ok: true, online: true, pet: pet, mode: String(o.mode || ''), sleeping: sleeping,
      anim: animName, say: sayText,
      work: work ? { state: workState, task: workTask } : null,
      pose: ps.ok ? ps.pose : null,
      line: line,
    };
  }

  // 4.1.4.1 环境/天气：POST /environment 读城市与当前天气（Open-Meteo 免 key，身体侧已缓存 1 小时）。
  //         fresh=1 跳过缓存强制重查；定位不到城市或天气时对应字段为空，不编数值。
  async function environment(fresh) {
    if (await probe(false) === false) return { ok: false, reason: 'not-available', error: lastError };
    const q = '/environment' + (fresh ? '?fresh=1' : '');
    const r = await request('POST', q, {}, 6000);
    const json = r.json || null;
    const ok = r.status === 200 && !!json && json.ok !== false;
    if (!ok) return { ok: false, reason: r.reason || r.error || ('HTTP ' + r.status), region: '', city: '', weather: null };
    const w = json.weather && typeof json.weather === 'object' ? json.weather : null;
    return {
      ok: true,
      region: String(json.region || ''),
      city: String(json.city || ''),
      weather: w,
      reason: '',
    };
  }

  // 4.1.5 播放回执：等终态（ended / failed / cancelled），超时回当前状态且 matched=false。
  //        dsh-pet 只允许 ?wait 与 ?timeout 成对出现，timeout 上限 10 秒。
  async function playback(playbackId, waitMs) {
    const id = String(playbackId || '').trim();
    if (!id) return { ok: false, reason: 'empty-id' };
    const ms = Math.min(10000, Math.max(0, Number(waitMs) || 8000));
    const q = '/playback/' + encodeURIComponent(id)
      + '?wait=' + encodeURIComponent('ended,failed,cancelled')
      + '&timeout=' + encodeURIComponent(String(ms));
    const r = await request('GET', q, undefined, ms + 1500);
    const json = r.json || null;
    const ok = r.status === 200 && !!json && json.ok !== false;
    return {
      ok: ok,
      status: json && json.status ? String(json.status) : '',
      matched: !!(json && json.matched),
      reason: r.reason || r.error || ('HTTP ' + r.status),
    };
  }

  // 4.1.6 独立锁与气泡：给「安静一会儿」这类控制用。say() 内部是短锁，这里给外部明确持有。
  async function lock(ttl) {
    const t = Math.max(1000, Math.min(10 * 60 * 1000, Number(ttl) || 30000));
    const r = await request('POST', '/lock?pet=' + encodeURIComponent(pet) + '&surface=desktop', { ttl: t }, 3000);
    const json = r.json || null;
    const ok = r.status === 200 && !!json && json.ok !== false && !!json.lockId;
    return {
      ok: ok,
      lockId: ok ? String(json.lockId) : '',
      expiresAt: json && json.expiresAt ? json.expiresAt : null,
      ttl: t,
      reason: r.reason || r.error || ('HTTP ' + r.status),
    };
  }

  async function unlock(lockId) {
    const id = String(lockId || '').trim();
    if (!id) return { ok: false, reason: 'empty-lock-id' };
    const r = await request('POST', '/lock/release?pet=' + encodeURIComponent(pet), { lockId: id }, 2500);
    return { ok: r.status === 200 && (!r.json || r.json.ok !== false), reason: r.reason || r.error || ('HTTP ' + r.status) };
  }

  async function clearBubble() {
    const r = await request('POST', '/bubble/clear?pet=' + encodeURIComponent(pet) + '&surface=desktop', undefined, 2500);
    return { ok: r.status === 200 && (!r.json || r.json.ok !== false), reason: r.reason || r.error || ('HTTP ' + r.status) };
  }

  // 4.2 睡下 / 叫醒：让 dsh-pet 把自动来源摘掉，别让待机随机链和导演继续动。
  //     睡觉是宿主内存态，壳重启会醒；这里只做用户命令的转发，不保存第二份睡眠配置。
  async function sleep() {
    if (await probe(false) === false) return { ok: false, reason: 'not-available', error: lastError };
    const wasResting = resting;
    resting = true;              // 先拦住导演的点播，避免 /sleep 往返的几毫秒里又播一个待机动作
    // 气泡锁没释放时 dsh-pet 会回 locked（取锁本身会叫醒宠物）。最多等 2 秒再放弃，
    // 免得用户说完“歇着吧”刚好撞上上一句气泡，命令被一次失败吞掉。
    let r = null;
    for (let i = 0; i < 3; i++) {
      r = await request('POST', '/sleep?pet=' + encodeURIComponent(pet) + '&surface=desktop', undefined, 3000);
      if (!(r.status === 200 && r.json && r.json.ok === false && String(r.json.reason || '') === 'locked')) break;
      await new Promise((resolve) => setTimeout(resolve, 700));
    }
    const ok = r.status === 200 && (!r.json || r.json.ok !== false);
    if (!ok) resting = wasResting;
    return {
      ok: ok,
      reason: r.reason || r.error || ('HTTP ' + r.status),
      sleeping: ok ? !!(r.json && r.json.sleeping !== false) : resting,
    };
  }

  async function wake() {
    if (await probe(false) === false) return { ok: false, reason: 'not-available', error: lastError };
    const r = await request('POST', '/wake?pet=' + encodeURIComponent(pet) + '&surface=desktop', undefined, 3000);
    const ok = r.status === 200 && (!r.json || r.json.ok !== false);
    if (ok) resting = false;
    return { ok: ok, reason: r.reason || r.error || ('HTTP ' + r.status), sleeping: resting };
  }

  function isResting() { return !!resting; }

  // 5. 长轮询：顶栏通知靠它；since 用上一次的全局 counter，timeout 最大 10 秒（与 dsh-pet 契约一致）
  async function waitState(since, timeoutMs) {
    const q = '/state?since=' + encodeURIComponent(String(since || 0))
      + '&timeout=' + encodeURIComponent(String(Math.max(0, Number(timeoutMs) || 0)));
    const r = await request('GET', q, undefined, Math.max(3000, Number(timeoutMs) + 1500));
    if (r.status !== 200 || !r.json) return { ok: false, reason: r.reason || r.error || ('HTTP ' + r.status) };
    return { ok: true, json: r.json };
  }

  // 6. 待办：dsh-pet 的 /todos 只保留桌面面板遗留；工作台顶栏真源是 _待办.md（不在这里读写）
  async function todos() {
    const r = await request('GET', '/todos', undefined, 2500);
    if (r.status !== 200 || !r.json || r.json.ok === false) {
      return { ok: false, reason: r.reason || r.error || ('HTTP ' + r.status), todos: [] };
    }
    return { ok: true, todos: Array.isArray(r.json.todos) ? r.json.todos : [] };
  }
  async function todoAdd(text) {
    const t = String(text || '').trim();
    if (!t) return { ok: false, reason: 'empty-text' };
    const r = await request('POST', '/todos', { text: t }, 3000);
    return { ok: r.status === 200 && (!r.json || r.json.ok !== false), todo: (r.json && r.json.todo) || null, reason: r.reason || r.error || '' };
  }
  async function todoToggle(id, done) {
    const tid = String(id || '').trim();
    if (!tid) return { ok: false, reason: 'empty-id' };
    const r = await request('PATCH', '/todos/' + encodeURIComponent(tid), { done: !!done }, 3000);
    return { ok: r.status === 200 && (!r.json || r.json.ok !== false), todo: (r.json && r.json.todo) || null, reason: r.reason || r.error || '' };
  }
  async function todoRemove(id) {
    const tid = String(id || '').trim();
    if (!tid) return { ok: false, reason: 'empty-id' };
    const r = await request('DELETE', '/todos/' + encodeURIComponent(tid), undefined, 3000);
    return { ok: r.status === 200 && (!r.json || r.json.ok !== false), reason: r.reason || r.error || '' };
  }

  // 7. 右键菜单：owner 级整体覆盖；查询即清空，所以由主进程持续长轮询
  const MENU_OWNER = 'workbench';
  async function setMenuItems(labels) {
    const arr = Array.isArray(labels) ? labels : [];
    const r = await request('POST', '/menu/item', { owner: MENU_OWNER, labels: arr, target: 'desktop' }, 3000);
    return { ok: r.status === 200 && (!r.json || r.json.ok !== false), reason: r.reason || r.error || '', owner: MENU_OWNER };
  }
  async function pollMenu(waitMs) {
    const w = Math.min(10000, Math.max(0, Number(waitMs) || 0));
    const r = await request(
      'GET',
      '/menu/events?owner=' + encodeURIComponent(MENU_OWNER) + '&wait=' + encodeURIComponent(String(w)),
      undefined,
      w + 1500
    );
    if (r.status !== 200 || !r.json) return { ok: false, reason: r.reason || r.error || ('HTTP ' + r.status), events: {} };
    if (r.json.ok === false) return { ok: false, reason: r.reason || 'menu-failed', events: {} };
    return { ok: true, events: (r.json.events && typeof r.json.events === 'object') ? r.json.events : {}, owner: MENU_OWNER };
  }

  // 8. 配置 / 语音：dsh-pet 的 /config 是唯一真源；PUT 只带白名单字段，其余由它自己保留
  function pickMainConfig(json) {
    if (!json || typeof json !== 'object') return null;
    if (json[pet] && Array.isArray(json[pet].pets)) return json[pet];
    for (const key of Object.keys(json)) {
      if (json[key] && Array.isArray(json[key].pets)) return json[key];
    }
    return null;
  }
  async function getConfig() {
    const r = await request('GET', '/config', undefined, 2500);
    if (r.status !== 200 || !r.json) return { ok: false, reason: r.reason || r.error || ('HTTP ' + r.status), config: null };
    return { ok: true, config: r.json, main: pickMainConfig(r.json) };
  }
  function voiceOf(main) {
    const m = main || {};
    return {
      enabled: m.voiceEnabled === true,
      name: String(m.voiceName || 'edge/zh-CN-XiaoyiNeural'),
      volume: Number.isFinite(Number(m.voiceVolume)) ? Number(m.voiceVolume) : 1,
      whisper: m.voiceWhisperEnabled === true,
      todo: m.voiceTodoEnabled === true,
      notify: m.voiceNotifyEnabled === true,
      notificationsEnabled: m.notificationsEnabled !== false
    };
  }
  async function getVoice() {
    const c = await getConfig();
    if (!c.ok) return { ok: false, reason: c.reason, voice: voiceOf(null) };
    return { ok: true, voice: voiceOf(c.main), source: c.main ? 'dsh-pet' : 'default' };
  }
  async function setVoice(v) {
    const o = v || {};
    const c = await getConfig();
    if (!c.ok || !c.main || !Array.isArray(c.main.pets) || !c.main.pets.length) {
      return { ok: false, reason: c.reason || 'config-unreadable' };
    }
    const body = { pets: c.main.pets };
    if (o.enabled !== undefined) body.voiceEnabled = !!o.enabled;
    if (o.name !== undefined) body.voiceName = String(o.name || '').trim() || 'edge/zh-CN-XiaoyiNeural';
    if (o.volume !== undefined) body.voiceVolume = Math.min(1, Math.max(0, Number(o.volume) || 0));
    if (o.whisper !== undefined) body.voiceWhisperEnabled = !!o.whisper;
    if (o.todo !== undefined) body.voiceTodoEnabled = !!o.todo;
    if (o.notify !== undefined) body.voiceNotifyEnabled = !!o.notify;
    if (o.notificationsEnabled !== undefined) body.notificationsEnabled = !!o.notificationsEnabled;
    body.speechProvider = 'dsh';
    const r = await request('PUT', '/config', body, 8000);
    if (r.status !== 200 || (r.json && r.json.ok === false)) {
      return { ok: false, reason: r.reason || r.error || ('HTTP ' + r.status) };
    }
    return { ok: true, voice: voiceOf(c.main) };
  }

  // 9. 给主进程/设置面板看的当前客户端状态（不暴露 token）
  function state() {
    return {
      base: base, pet: pet, mode: String(o.mode || ''), available: available,
      lastState: lastState, lastTask: lastTask, lastError: lastError, hasToken: !!token, resting: !!resting
    };
  }

  return {
    push: push, say: say, anim: anim, sleep: sleep, wake: wake, isResting: isResting, probe: probe, state: state,
    position: position, throwPet: throwPet, pose: pose, playback: playback,
    lock: lock, unlock: unlock, clearBubble: clearBubble, status: status, environment: environment,
    waitState: waitState,
    todos: todos, todoAdd: todoAdd, todoToggle: todoToggle, todoRemove: todoRemove,
    setMenuItems: setMenuItems, pollMenu: pollMenu,
    getVoice: getVoice, setVoice: setVoice, getConfig: getConfig
  };
}

module.exports = { createClient };
