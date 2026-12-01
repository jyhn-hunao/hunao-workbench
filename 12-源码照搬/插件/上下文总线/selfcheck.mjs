// 上下文总线自检 —— 不挂引擎，只验纯函数与 pre-step 生命周期
// 用法：node 12-源码照搬\插件\上下文总线\selfcheck.mjs   （exit 1 = 有断言失败）
// 覆盖：归一化 / 排序 / 总预算裁剪 / 核心段不砍 / 合并文本 / enforce 接管 / shadow 不接管 /
//       无总线时业务插件不会拿到 true / 空段不产出消息
process.env.DSH_CONTEXT_BUS_NO_LOG = '1'

const { normalizeSection, mergeSections, mergedText, apply } = await import('./index.js')

let pass = 0
const fails = []
function ok(name, cond) {
  if (cond) { pass += 1; return }
  fails.push(name)
}
function eq(name, a, b) {
  ok(name + '（实际 ' + JSON.stringify(a) + '）', JSON.stringify(a) === JSON.stringify(b))
}

// ---------- 1. 归一化 ----------
ok('空文本返回 null', normalizeSection({ id: 'x', text: '   ' }) === null)
ok('非对象返回 null', normalizeSection(null) === null)
const n1 = normalizeSection({ text: 'abc' }, 3)
eq('缺 id 给 anon', n1.id, 'anon-3')
eq('缺 priority 默认 50', n1.priority, 50)
eq('chars 按字符数', n1.chars, 3)
const n2 = normalizeSection({ id: 'a', text: '你好', priority: 10, meta: { k: 1 } })
eq('priority 透传', n2.priority, 10)
eq('meta 透传', n2.meta.k, 1)
eq('title 缺省取 id', normalizeSection({ id: 'q', text: 'x' }).title, 'q')

// ---------- 2. 排序与裁剪 ----------
const sec = (id, chars, priority) => ({ id, text: 'x'.repeat(chars), priority })
const r1 = mergeSections([sec('route', 100, 90), sec('memory', 200, 10), sec('social', 150, 30)], 6000, 10)
eq('排序：10 在前', r1.kept.map((s) => s.id), ['memory', 'social', 'route'])
eq('总字数', r1.total, 450)
ok('未超预算 over=false', r1.over === false)

// 超预算：budget 300，450 字要砍 150 —— 从 priority 最大的 route(100) 开始，
// 砍完仍超（350）继续砍 social(150)，落在 200 才停
const r2 = mergeSections([sec('memory', 200, 10), sec('social', 150, 30), sec('route', 100, 90)], 300, 10)
eq('超预算从 priority 最大的开始砍', r2.dropped.map((s) => s.id), ['route', 'social'])
eq('砍到不超为止，剩核心段', r2.kept.map((s) => s.id), ['memory'])
ok('裁剪后 total 回到预算内', r2.total <= 300)

// 砍到核心段就停手：budget 50，只有一段核心 200 字
const r3 = mergeSections([sec('memory', 200, 10)], 50, 10)
eq('核心段不砍', r3.kept.map((s) => s.id), ['memory'])
ok('宁可超也不丢底线（over=true）', r3.over === true)

// 非核心段超预算全砍
const r4 = mergeSections([sec('route', 100, 90)], 50, 10)
eq('非核心可全砍', r4.kept.length, 0)
eq('dropped 记一笔', r4.dropped.map((s) => s.id), ['route'])

// 同 priority 按 id 稳定排序
const r5 = mergeSections([sec('b', 10, 50), sec('a', 10, 50)], 6000, 10)
eq('同优先级按 id 排', r5.kept.map((s) => s.id), ['a', 'b'])

// 空段直接不参与
const r6 = mergeSections([{ id: 'empty', text: '' }, sec('ok', 10, 10)], 6000, 10)
eq('空段被丢', r6.kept.map((s) => s.id), ['ok'])

// ---------- 3. 合并文本 ----------
const t1 = mergedText(r1.kept)
ok('合并文本包含各段', t1.includes('x'.repeat(100)) && t1.includes('x'.repeat(200)))
ok('末尾有"不是用户发言"声明', t1.includes('不是用户发言'))
eq('空段合并为空串', mergedText([]), '')

// ---------- 4. 生命周期（假 ctx） ----------
function makeCtx() {
  const services = new Map()
  const listeners = []
  const ctx = {
    logger: { info() {}, warn() {} },
    on(ev, fn) { listeners.push({ ev, fn }) },
    provide(k, v) { services.set(k, v); return () => services.delete(k) },
    effect() {},
    get(k) { return services.get(k) },
  }
  return { ctx, services, listeners }
}

async function runRound(listeners, supplier, agent = { session: { id: 'session-test' } }, turn = 1) {
  const terminal = async () => {
    supplier()
    return { kind: 'enter', messages: [{ role: 'user', content: [{ type: 'text', text: '真实用户消息' }] }] }
  }
  return listeners[0].fn({ agent, turn, messages: [] }, terminal)
}

{
  const { ctx, services, listeners } = makeCtx()
  apply(ctx, { mode: 'enforce', budget: 6000, corePriority: 10 })
  const bus = services.get('context-bus')
  ok('服务已 provide', !!bus)
  let ret = null
  const down = await runRound(listeners, () => {
    ret = [bus.add({ id: 'memory', text: '记忆段', priority: 10 }), bus.add({ id: 'route', text: '路由段', priority: 90 })]
  })
  eq('enforce：两次 add 都返回 true', ret, [true, true])
  const injected = down.messages.filter((m) => m.source && m.source.kind === 'context-bus')
  eq('enforce：只追加一条合并消息', injected.length, 1)
  ok('合并消息含两段', injected[0].content[0].text.includes('记忆段') && injected[0].content[0].text.includes('路由段'))
  eq('source.sections 记来源', injected[0].source.sections, ['memory', 'route'])
  ok('真实用户消息还在（且在前面）', down.messages[0].content[0].text === '真实用户消息')
}

{
  const { ctx, services, listeners } = makeCtx()
  apply(ctx, { mode: 'shadow', budget: 6000 })
  const bus = services.get('context-bus')
  const ret = []
  const down = await runRound(listeners, () => { ret.push(bus.add({ id: 'memory', text: '记忆段', priority: 10 })) })
  eq('shadow：add 返回 false（业务插件走老路）', ret, [false])
  eq('shadow：总线自己不追加消息', down.messages.length, 1)
}

{
  const { ctx, services, listeners } = makeCtx()
  apply(ctx, { mode: 'enforce' })
  const bus = services.get('context-bus')
  const down = await runRound(listeners, () => {})
  eq('没有任何 add：不产出消息', down.messages.length, 1)
  ok('业务侧即使在 als 外调用也不会炸', bus.add({ id: 'x', text: 'y' }) === false)
}

{
  // 下游不是 enter（例如被别的前置条件拦下）：不注入
  const { ctx, listeners } = makeCtx()
  apply(ctx, { mode: 'enforce' })
  const terminal = async () => ({ kind: 'reject', messages: [] })
  const down = await listeners[0].fn({ agent: { session: { id: 's' } }, turn: 1, messages: [] }, terminal)
  eq('非 enter 不注入', down.kind, 'reject')
  eq('非 enter 消息数不变', down.messages.length, 0)
}

{
  // 超预算的端到端：route 被裁，核心段仍在
  const { ctx, services, listeners } = makeCtx()
  apply(ctx, { mode: 'enforce', budget: 20, corePriority: 10 })
  const bus = services.get('context-bus')
  const down = await runRound(listeners, () => {
    bus.add({ id: 'memory', text: 'x'.repeat(10), priority: 10 })
    bus.add({ id: 'route', text: 'y'.repeat(100), priority: 90 })
  })
  const txt = down.messages.find((m) => m.source && m.source.kind === 'context-bus').content[0].text
  ok('核心段保留', txt.includes('x'.repeat(10)))
  ok('超预算的非核心段被裁', !txt.includes('y'.repeat(100)))
}

// ---------- 5. 三个业务插件都已接入（静态断言：只看源码，不启动引擎） ----------
{
  const fs = await import('node:fs')
  const path = await import('node:path')
  const { fileURLToPath } = await import('node:url')
  const HERE = path.dirname(fileURLToPath(import.meta.url))
  const PLUG = path.resolve(HERE, '..')
  for (const [dir, id] of [['记忆回响', 'memory-recall'], ['回信路由', 'reply-router'], ['社交策略', 'social-policy']]) {
    let src = ''
    try { src = fs.readFileSync(path.join(PLUG, dir, 'index.js'), 'utf8') } catch { /* 下面断言会失败 */ }
    ok(dir + '：会去取 context-bus', src.includes("get('context-bus')"))
    ok(dir + '：add 的 id 是 ' + id, src.includes("id: '" + id + "'"))
    ok(dir + '：保留原来的 append 兜底', src.includes('messages: [...downstream.messages, msg]'))
  }
}

// ---------- 汇总 ----------
console.log('上下文总线自检：' + pass + ' 项通过' + (fails.length ? '，' + fails.length + ' 项失败' : ''))
if (fails.length) {
  fails.forEach((f) => console.log('  ✗ ' + f))
  process.exit(1)
}
process.exit(0)
