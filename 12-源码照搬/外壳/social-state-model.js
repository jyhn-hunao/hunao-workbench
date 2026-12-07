'use strict'
// social-state-model.js —— 关系 / 情绪的纯函数与标准表（2026-12-07 · 超线拆分）
//
// 从 social-state.js 整段搬出：标准表（STAGES / MOOD_TONE / DEFAULT_CONFIG…）+ 归一化 + 曲线 + 语气计划，
// 全部是无状态纯函数；createStore（有状态、读写文件）仍留在 social-state.js。
// 拆分只为把单文件压到 1500 行红线以内，函数体一行未改。

const fs = require('fs')
const path = require('path')


const DATA_DIR = process.env.DSH_SHELL_DATA || path.join(__dirname, 'data')
const REL_FILE = path.join(DATA_DIR, '社交关系.json')
const MOOD_FILE = path.join(DATA_DIR, '社交情绪.json')
const SESSIONS_FILE = path.join(DATA_DIR, '社交会话.json')
// 取 home 必须等到真正调用时再读 env：main.js 顶部的 require 早于它写回 DSH_HOME，
// 在模块加载时算成常量，安装版就会退回 resources\引擎数据（另一份数据目录）。
function defaultDshHome() {
  return process.env.DSH_HOME || process.env.DSH_CUSTOMER_HOME || path.join(__dirname, '..', '引擎数据', '.dsh')
}

// 情绪联动表：每个标签对回复表达的影响，全部可观测；2026-11-24 起由 DEFAULT_MOOD_EFFECTS 固定。
// maxChars / maxSentences 为 0 表示不额外限制；系数 1 表示不改变原通道概率。
const DEFAULT_MOOD_EFFECTS = {
  平静: { maxChars: 0, maxSentences: 0, emojiFactor: 1, stickerFactor: 1, voiceFactor: 1, groupFactor: 1 },
  开心: { maxChars: 160, maxSentences: 3, emojiFactor: 1.2, stickerFactor: 1, voiceFactor: 1.1, groupFactor: 1.1 },
  兴奋: { maxChars: 180, maxSentences: 4, emojiFactor: 1.3, stickerFactor: 1, voiceFactor: 1.2, groupFactor: 1.2 },
  得意: { maxChars: 150, maxSentences: 3, emojiFactor: 1.1, stickerFactor: 1, voiceFactor: 1.1, groupFactor: 1.1 },
  低落: { maxChars: 40, maxSentences: 1, emojiFactor: 0, stickerFactor: 0, voiceFactor: 0, groupFactor: 0.7 },
  委屈: { maxChars: 40, maxSentences: 1, emojiFactor: 0, stickerFactor: 0, voiceFactor: 0, groupFactor: 0.7 },
  烦躁: { maxChars: 35, maxSentences: 1, emojiFactor: 0, stickerFactor: 0, voiceFactor: 0, groupFactor: 0.6 },
  疲惫: { maxChars: 40, maxSentences: 1, emojiFactor: 0, stickerFactor: 0, voiceFactor: 0.3, groupFactor: 0.6 },
  心虚: { maxChars: 60, maxSentences: 2, emojiFactor: 0.5, stickerFactor: 0.5, voiceFactor: 0.8, groupFactor: 0.8 }
}

// 所有默认值都进 DEFAULT_CONFIG；2026-11-24 起分数 / 曲线 / 联动表是固定标准，面板只读。
const DEFAULT_CONFIG = {
  version: 3,
  enabled: true,
  inject: true,
  modelNotesEnabled: true,
  // 注入
  groupRosterLimit: 10,
  cardMaxChars: 600,
  // 初始值：只给「新建档案」用作起点，之后仍按熟悉度公式 / 好感事件 / 衰减继续变。
  // 60 是用户指定的新人初始值；主人档案由 owner* 单独覆盖，不跟随这个初始值。
  privateAffinity: 60,
  groupAffinity: 60,
  privateFamiliarity: 60,
  groupFamiliarity: 60,
  // 主人：称呼与初始值都可改；默认按这两个别名认人，避免把「静音胡闹」叫出口。
  ownerAliases: ['静音胡闹', '胡闹'],
  ownerSenderIds: [],
  ownerPreferredName: '胡闹',
  ownerRole: '主人',
  ownerFamiliarity: 100,
  ownerAffinity: 100,
  // 熟悉度：由档案统计折算，公式完全可见
  familiarityMsgWeight: 0.5,
  familiarityDayWeight: 3,
  seedMinMessages: 2,
  // 档位阈值：熟悉度到多少算「认识 / 普通朋友 / 熟 / 自己人」；滞回点防止在边界来回跳
  stageKnown: 20,
  stageFriend: 40,
  stageClose: 70,
  stageInner: 80,
  stageCloseAffinity: 10,
  stageInnerAffinity: 30,
  stageHysteresis: 5,
  // 好感：只由事件改，带单次 / 单日上限；曲线负责非对称增益与自然回落
  affinityEventMax: 3,
  affinityDailyCap: 6,
  affinitySevereMax: 10,
  // 三条曲线：唯一参数块，函数只读这里
  curves: {
    familiarity: {
      gainScale: 40,
      dailyGainCap: 4,
      graceDays: 21,
      decayHalfLifeDays: 120,
      floor: 20
    },
    affinity: {
      positiveDiminish: 0.5,
      negativeAmplify: 0.5,
      graceDays: 14,
      positiveHalfLifeDays: 180,
      negativeHalfLifeDays: 240,
      repairPenaltyHours: 72,
      repairEfficiency: 0.5
    },
    mood: {
      halfLifeMin: 90,
      // 2026-12-02：15 太高——标准单次情绪 +3~8，一次最强 +8 也到不了 15，
      // 结果情绪永远显示「平静」。降到 6：一次明确信号（±4~6）就能看见，弱信号仍被挡。
      visible: 6,
      switchMargin: 0.6,
      positiveMax: 60,
      negativeMax: 70,
      eventMax: 8,
      dailyCap: 20
    }
  },
  moodEffects: DEFAULT_MOOD_EFFECTS,
  // 群接话：只做小幅加权，界面能看到每个档位的系数
  groupBiasEnabled: true,
  groupBiasMin: 0.5,
  groupBiasMax: 1.5,
  groupBias: {
    hate: 0.5,
    cold: 0.8,
    stranger: 0.6,
    known: 1,
    friend: 1.1,
    close: 1.3,
    inner: 1.5
  }
}

// 2026-11-24：以下字段是关系与情绪的固定标准，只由代码定义。
// 面板不提供输入框；normalizeConfig 每次读盘都会把文件里的旧值重置回 DEFAULT_CONFIG，
// 避免出现「面板一套、CLI 一套、文件第三套」的口径。
const STANDARD_LOCKED_KEYS = [
  'privateAffinity', 'groupAffinity', 'privateFamiliarity', 'groupFamiliarity',
  'ownerFamiliarity', 'ownerAffinity',
  'familiarityMsgWeight', 'familiarityDayWeight', 'seedMinMessages',
  'stageKnown', 'stageFriend', 'stageClose', 'stageInner',
  'stageCloseAffinity', 'stageInnerAffinity', 'stageHysteresis',
  'affinityEventMax', 'affinityDailyCap', 'affinitySevereMax',
  'groupBiasEnabled', 'groupBiasMin', 'groupBiasMax'
]

function applyStandard(c) {
  for (const key of STANDARD_LOCKED_KEYS) {
    const v = DEFAULT_CONFIG[key]
    c[key] = isObj(v) || Array.isArray(v) ? clone(v) : v
  }
  c.curves = normalizeCurves(DEFAULT_CONFIG.curves)
  c.moodEffects = normalizeMoodEffects(DEFAULT_CONFIG.moodEffects)
  c.groupBias = clone(DEFAULT_CONFIG.groupBias)
  c.version = 3
  return c
}

const STAGES = [
  { key: 'hate', label: '反感', min: -999, max: -30, fam: false },
  { key: 'cold', label: '有芥蒂', min: -29, max: -1, fam: false },
  { key: 'stranger', label: '生人', min: 0, max: 19, fam: true },
  { key: 'known', label: '认识', min: 20, max: 39, fam: true },
  { key: 'friend', label: '普通朋友', min: 40, max: 59, fam: true },
  { key: 'close', label: '熟', min: 60, max: 79, fam: true },
  { key: 'inner', label: '自己人', min: 80, max: 100, fam: true }
]

const FAM_BANDS = [
  { key: 'stranger', label: '生人', min: 0, max: 19 },
  { key: 'known', label: '认识', min: 20, max: 39 },
  { key: 'friend', label: '普通朋友', min: 40, max: 59 },
  { key: 'close', label: '熟', min: 60, max: 79 },
  { key: 'inner', label: '自己人', min: 80, max: 100 }
]

const STAGE_GUIDE = {
  hate: '只回必要信息，1 句；不主动、不接玩笑；不讽刺、不阴阳、不翻旧账。',
  cold: '礼貌但简短，1–2 句；不主动找话，不接玩笑；不假装亲热。',
  stranger: '1–2 句，客气；不追问私事、不用昵称；他问正事就答，可以顺带说一句自己的看法。',
  known: '2–3 句；可以顺着话题多接一句、带个轻松话头；可轻度接梗。',
  friend: '2–3 句；可以接梗、补一句感受；聊得起来时主动带个话头。',
  close: '2–4 句；可以损一句，不用客气；会顺着话题往下聊，别拿雷点开玩笑。',
  inner: '2–4 句；可以主动关心、记得细节；像真人聊天那样接话、延伸、抛话头，不替对方做主。'
}

// 关系档位 → 可执行表达参数（2026-11-27 补：原来只有 STAGE_GUIDE 一句软话，模型可以不听）。
// 分工：情绪管「此刻什么状态」，档位管「对这个人能到什么程度」；
// composeReplyPlan 里两者取严——长度/句数取更小值，概率类系数相乘，谁也放宽不了对方。
// initiative 0–1 主动开口强度；tease 0–1 玩笑尺度；address none|name|nick 称呼策略；
// care 0–1 主动关心；voiceFactor 0–2 语音概率；maxChars/maxSentences 为 0 表示不额外限（与 moodPlan 同语义）。
const STAGE_PLAN = {
  hate: { maxChars: 40, maxSentences: 1, initiative: 0, tease: 0, address: 'none', emojiFactor: 0, stickerFactor: 0, voiceFactor: 0, care: 0, note: '只回必要信息，不主动、不接玩笑' },
  cold: { maxChars: 70, maxSentences: 2, initiative: 0.1, tease: 0, address: 'none', emojiFactor: 0.4, stickerFactor: 0, voiceFactor: 0, care: 0, note: '礼貌但简短，不假装亲热' },
  stranger: { maxChars: 90, maxSentences: 2, initiative: 0.15, tease: 0.1, address: 'none', emojiFactor: 0.6, stickerFactor: 0.5, voiceFactor: 0, care: 0.1, note: '客气，不追问私事、不用昵称' },
  known: { maxChars: 130, maxSentences: 3, initiative: 0.35, tease: 0.3, address: 'name', emojiFactor: 0.9, stickerFactor: 0.8, voiceFactor: 0.5, care: 0.3, note: '可顺着话题多接一句、带话头，轻度接梗' },
  friend: { maxChars: 160, maxSentences: 3, initiative: 0.55, tease: 0.5, address: 'name', emojiFactor: 1, stickerFactor: 1, voiceFactor: 1, care: 0.5, note: '接梗、补感受，聊起来会主动带话头' },
  close: { maxChars: 200, maxSentences: 4, initiative: 0.7, tease: 0.7, address: 'nick', emojiFactor: 1.1, stickerFactor: 1.1, voiceFactor: 1.2, care: 0.8, note: '顺着话题往下聊，可以损一句' },
  inner: { maxChars: 240, maxSentences: 4, initiative: 0.9, tease: 0.8, address: 'nick', emojiFactor: 1.2, stickerFactor: 1.2, voiceFactor: 1.3, care: 1, note: '像真人闲聊：接话、延伸、抛话头，主动关心记得细节' }
}

// 不传档位 = 关系层不参与（保持纯情绪的老行为，外发闸门和语音概率这类不知道「对谁」的地方用这条）。
const NEUTRAL_RELATION_PLAN = {
  stage: '', note: '', maxChars: 0, maxSentences: 0, initiative: 1, tease: 1,
  address: 'name', emojiFactor: 1, stickerFactor: 1, voiceFactor: 1, care: 1
}

const ADDRESS_TEXT = { none: '只用「你」，不叫名字/昵称', name: '可以叫名字', nick: '可以叫昵称/外号' }

// ---------- 语气层（2026-11-27）----------
// 参数管「能说多少」，这里管「说出来是什么味儿」——字数上限听不出亲疏，语气才听得出来。
// 用户明确要求：情绪 / 好感 / 熟悉要落到交流时的语气文字上，不能只是面板上的数字。
// 每档五个维度（称呼 / 客气 / 句尾 / 自称 / 玩笑）+ 两句该档位的样例；`{who}` 由对方的显示名替换。
// ⛔ 改这里先想清楚：样例是「味儿」的锚，写成通用助手腔会把整档带跑。
const STAGE_TONE = {
  hate: {
    call: '只叫「你」，不叫名字',
    polite: '公事公办，除必要的一句「麻烦」不加客套',
    tail: '一句说完就停，用句号收，不拖省略号',
    self: '「我」，不撒娇、不卖乖',
    bite: '不接对方的玩笑，也不怼',
    samples: ['这个我不清楚，你问别人。', '行，知道了。']
  },
  cold: {
    call: '叫「你」，不叫名字',
    polite: '保持客气：开头「你好」，收尾不用「拜拜」',
    tail: '完整句，句号收尾，不堆语气词',
    self: '「我」，客气但不亲',
    bite: '不损人，只把话说完',
    samples: ['嗯，我知道了。', '这事我这边处理不了。']
  },
  stranger: {
    call: '叫「你」或对方的公开称呼，不叫昵称',
    polite: '基本礼貌：要人帮忙先说「麻烦」，收尾一句「谢谢」',
    tail: '句子说完整，别用「…」拖尾，也别连发三条',
    self: '「我」，不套近乎',
    bite: '不开玩笑、不损人；接梗也只接一句',
    samples: ['麻烦你再说一遍，我没听清。', '谢谢，我知道了。']
  },
  known: {
    call: '叫「{who}」，别加「哥」「姐」这类攀关系的',
    polite: '客气降一档：可以不说「麻烦」，但也别张口就使唤人',
    tail: '一到两句，句末可以带个「吧」「呢」，别一口一个语气词',
    self: '「我」，正常说话',
    bite: '能接一句轻梗，别主动损人',
    samples: ['{who}，这个我看过了。', '行吧，回头再说。']
  },
  friend: {
    call: '叫「{who}」；熟了点可以省掉称呼直接说事',
    polite: '不用敬语，但也别太冲',
    tail: '短句为主，可以带「哈」「欸」，偶尔省句号',
    self: '「我」，不说「咱」',
    bite: '可以接梗、可以自嘲；损人也只损半句',
    samples: ['欸，你说的那个我看完了。', '行，那我等你。']
  },
  close: {
    call: '叫「{who}」或外号，别喊全名',
    polite: '不写敬语：「请问」「麻烦你」「谢谢」这类说了反而见外',
    tail: '短句连发，句号可省，该拖就拖「…」；别写书面语、别排比',
    self: '「我」，急了能说「我说」',
    bite: '可以损一句，损完自己先笑；被夸别客气，接着',
    samples: ['{who}，你又忘了。', '得，我等你到几点？']
  },
  inner: {
    call: '叫「{who}」或外号，直接开口，不铺垫',
    polite: '敬语一根都不留：不说「请」「麻烦」「感谢」——那是对外人说的',
    tail: '短句连着说，句号可省，拖「…」、带「啊」「吧」「嘛」；不写书面语、不排比、不总结',
    self: '「我」，偶尔「饭团」',
    bite: '可以互相损；他夸你别客气，直接接',
    samples: ['行吧，你说的都对。', '哟，今儿想起我了？']
  }
}

// 情绪 → 语气尾巴（空串＝不加，平静时别啰嗦）
const MOOD_TONE = {
  平静: '',
  开心: '松一点，可以用「哈」「欸」，别端着',
  兴奋: '话稍微多一点，可以用感叹，但别连发',
  得意: '尾巴翘一点，允许自夸半句',
  低落: '句子更短，不硬撑、不解释，别用感叹号',
  委屈: '软一点，带「…」；熟人才许撒半句娇，生人面前不许',
  烦躁: '短促、直接：一句就完，不撒娇、不解释、不哄人',
  疲惫: '能省就省，别铺陈，别用感叹号',
  心虚: '少辩解，先认，话变短'
}

// 同档位按数值再细一档：熟悉的深浅决定「客气还剩几分」
function famToneText(fam) {
  const n = Number(fam) || 0
  if (n >= 90) return '熟到不用客套'
  if (n >= 75) return '熟'
  if (n >= 55) return '刚熟，客气还剩半分'
  return '还生'
}

function toneOf(stageKey, moodLabel, opts) {
  const o = opts || {}
  const key = STAGE_TONE[stageKey] ? stageKey : 'stranger'
  const t = STAGE_TONE[key]
  const who = String(o.who || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 20) || '你'
  const fill = (s) => String(s || '').replace(/\{who\}/g, who)
  const cozy = key === 'known' || key === 'friend' || key === 'close' || key === 'inner'
  let mood = MOOD_TONE[moodLabel] || ''
  if (key === 'hate' || key === 'cold') mood = ''
  // 生人 / 还生：情绪只留「别铺开」一句，不放撒娇、自夸这些熟人才有的尾巴
  else if (mood && !cozy) mood = '心情不外露，语气照旧，别把情绪铺开'
  return {
    stage: key,
    who,
    call: fill(t.call),
    polite: fill(t.polite),
    tail: fill(t.tail),
    self: fill(t.self),
    bite: fill(t.bite),
    mood,
    moodLabel: String(moodLabel || ''),
    // 「熟到不用客套」是熟人才有的尾巴：生人 / 冷淡档不摆这句，否则自相矛盾
    fam: (key === 'hate' || key === 'cold' || key === 'stranger') ? '' : famToneText(o.fam),
    samples: (t.samples || []).map(fill)
  }
}

// 注入用：三行以内说清「怎么说」，不是「能说多少」
function toneLines(tone) {
  const t = tone || {}
  const bits = []
  if (t.call) bits.push('称呼：' + t.call)
  if (t.polite) bits.push('客气：' + t.polite)
  if (t.tail) bits.push('句尾：' + t.tail)
  if (t.self) bits.push('自称：' + t.self)
  if (t.bite) bits.push('玩笑：' + t.bite)
  if (t.fam) bits.push(t.fam)
  const out = ['- 语气（照这个味儿说，别复述规则）：' + bits.join('｜')]
  if (t.mood) out.push('- 这会儿（' + t.moodLabel + '）：' + t.mood)
  if (t.samples && t.samples.length) out.push('- 这个味儿：①' + t.samples[0] + '　②' + (t.samples[1] || t.samples[0]))
  return out
}


function initiativeText(v) {
  const n = Number(v) || 0
  if (n <= 0) return '不主动开口'
  if (n < 0.3) return '很少主动'
  if (n < 0.5) return '偶尔主动'
  if (n < 0.7) return '会主动找你'
  return '经常主动'
}

function teaseText(v) {
  const n = Number(v) || 0
  if (n <= 0) return '不开玩笑'
  if (n < 0.3) return '只接轻梗'
  if (n < 0.5) return '可以接梗'
  if (n < 0.65) return '可以损一句'
  return '可以互相损'
}

function careText(v) {
  const n = Number(v) || 0
  if (n <= 0) return '不主动关心私事'
  if (n < 0.5) return '可以问一句近况'
  return '可以主动关心、记得细节'
}

function relationPlan(stageKey) {
  if (!stageKey) return Object.assign({}, NEUTRAL_RELATION_PLAN)
  const key = STAGE_PLAN[stageKey] ? stageKey : 'stranger'
  const p = STAGE_PLAN[key]
  return {
    stage: key,
    note: p.note,
    maxChars: p.maxChars,
    maxSentences: p.maxSentences,
    initiative: p.initiative,
    tease: p.tease,
    address: p.address,
    emojiFactor: p.emojiFactor,
    stickerFactor: p.stickerFactor,
    voiceFactor: p.voiceFactor,
    care: p.care
  }
}

// 情绪事件标准分：模型只报标签，分数按这张表折算。
// 2026-11-24 起不再让模型 / 面板自由填数字；单次仍受 curves.mood.eventMax 约束。
const MOOD_STANDARD_DELTA = {
  平静: 0,
  开心: 4,
  兴奋: 8,
  得意: 3,
  低落: -4,
  委屈: -6,
  烦躁: -6,
  疲惫: -4,
  心虚: -3
}

// 情绪信号词表（2026-12-02）：情绪原先只有「模型自觉调 social_note」一条路，实测从没触发过，
// 情绪永远是平静。这里按固定词表从对方原话认一眼：幅度小（±1~3）+ 每日 cap + 90 分钟半衰期，
// 误判会自己散掉；标准写死在代码里，不让模型 / 面板自由发挥。
const MOOD_SIGNALS = [
  { mood: '得意', delta: 6, re: /(厉害|牛啊|牛呀|太强了|好棒|真棒|多亏你|幸亏你|你真好|你最好了)/ },
  { mood: '开心', delta: 3, re: /(哈哈|笑死|太好笑|好玩|有趣|开心|高兴|太好了|妙啊)/ },
  { mood: '委屈', delta: -6, re: /(滚开|滚蛋|闭嘴|烦死|别烦我|讨厌你|走开|不理你了|凶什么|至于吗|你变了)/ },
  { mood: '烦躁', delta: -4, re: /(快点|赶紧|怎么还没|催你|急死|搞什么|又这样)/ },
  { mood: '低落', delta: -4, re: /^(哦+|嗯+|行吧|随便|知道了|好吧|呵呵)[。.!！~～…]*$/ },
  { mood: '疲惫', delta: -3, re: /(熬夜|通宵|好累|困死|撑不住|顶不住|累死)/ },
  { mood: '心虚', delta: -3, re: /(我错了|对不起|抱歉|不好意思|是我不好)/ }
]

// 情绪白名单：label / 正负倾向 / 精神头；不允许模型自由造词。
const MOOD_LABELS = {
  平静: { valence: 0, energy: 0.35 },
  开心: { valence: 0.6, energy: 0.55 },
  兴奋: { valence: 0.8, energy: 0.75 },
  得意: { valence: 0.5, energy: 0.6 },
  低落: { valence: -0.5, energy: 0.25 },
  委屈: { valence: -0.6, energy: 0.2 },
  烦躁: { valence: -0.5, energy: 0.6 },
  疲惫: { valence: -0.2, energy: 0.15 },
  心虚: { valence: -0.2, energy: 0.4 }
}

// 每个标签一张表达表；文件里缺字段就按默认补齐，标准值不接受面板写入。
function normalizeMoodEffects(raw) {
  const out = {}
  for (const label of Object.keys(MOOD_LABELS)) {
    const def = DEFAULT_MOOD_EFFECTS[label] || DEFAULT_MOOD_EFFECTS['平静']
    const src = isObj(raw) && isObj(raw[label]) ? raw[label] : {}
    out[label] = {
      maxChars: clampInt(src.maxChars, 0, 300, def.maxChars),
      maxSentences: clampInt(src.maxSentences, 0, 10, def.maxSentences),
      emojiFactor: clamp(src.emojiFactor === undefined ? def.emojiFactor : src.emojiFactor, 0, 2),
      stickerFactor: clamp(src.stickerFactor === undefined ? def.stickerFactor : src.stickerFactor, 0, 2),
      voiceFactor: clamp(src.voiceFactor === undefined ? def.voiceFactor : src.voiceFactor, 0, 2),
      groupFactor: clamp(src.groupFactor === undefined ? def.groupFactor : src.groupFactor, 0, 2)
    }
  }
  return out
}

function clone(v) {
  return JSON.parse(JSON.stringify(v))
}

function isObj(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function clamp(n, lo, hi) {
  const v = Number(n)
  if (!Number.isFinite(v)) return lo
  return Math.max(lo, Math.min(hi, Math.round(v * 1000) / 1000))
}

function clampInt(n, lo, hi, dflt) {
  const v = Number(n)
  if (!Number.isFinite(v)) return dflt
  return Math.max(lo, Math.min(hi, Math.round(v)))
}

function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function deepMerge(base, patch) {
  const out = isObj(base) ? clone(base) : {}
  if (!isObj(patch)) return out
  for (const k of Object.keys(patch)) {
    const v = patch[k]
    if (isObj(v) && isObj(out[k])) out[k] = deepMerge(out[k], v)
    else out[k] = Array.isArray(v) ? clone(v) : v
  }
  return out
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback }
}

function atomicWrite(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp-' + process.pid
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8')
  try { fs.renameSync(tmp, file) } catch {
    fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8')
    try { fs.unlinkSync(tmp) } catch { /* 临时文件清不掉不影响主流程 */ }
  }
}

function normalizeChannel(v) {
  const s = String(v || '').toLowerCase()
  if (s === 'lark') return 'feishu'
  if (s === 'wx' || s === 'weixin') return 'wechat'
  return s
}

function channelLabel(channel) {
  return ({ wechat: '微信', qq: 'QQ', feishu: '飞书' })[normalizeChannel(channel)] || String(channel || '其他')
}

function chatKeyOf(info) {
  const a = info || {}
  if (a.chatKey) return String(a.chatKey)
  const channel = normalizeChannel(a.channel)
  const type = String(a.chatType || '').toLowerCase() === 'group' ? 'group' : 'private'
  const id = String(a.chatId || '')
  return channel && id ? channel + ':' + type + ':' + id : ''
}

function parseChatKey(key) {
  const m = /^([^:]+):(private|group):(.*)$/.exec(String(key || ''))
  if (!m) return null
  return { channel: normalizeChannel(m[1]), chatType: m[2], chatId: m[3], chatKey: String(key) }
}

function cleanName(v) {
  return String(v || '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40)
}

function cleanText(v, max) {
  return String(v || '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, max || 200)
}

function normName(v) {
  return cleanName(v).toLowerCase()
}

function personSenderKey(senderId, name) {
  const id = String(senderId || '').trim()
  if (id) return 'id:' + id.slice(0, 80)
  const n = normName(name)
  return n ? 'name:' + n : ''
}

function personKeyOf(chatKey, senderId, name) {
  const sk = personSenderKey(senderId, name)
  return sk ? String(chatKey) + '#' + sk : ''
}

function chatPartOfPersonKey(key) {
  const s = String(key || '')
  const i = s.lastIndexOf('#')
  return i > 0 ? s.slice(0, i) : s
}

function localDay(ts) {
  const n = Number(ts) || 0
  if (!n) return ''
  return new Date(n + 8 * 3600 * 1000).toISOString().slice(0, 10)
}

function nowIso() {
  return new Date().toISOString()
}

// ---------- 配置 / 数据规范化 ----------

function normalizeCurves(raw) {
  const src = isObj(raw) ? raw : {}
  const fam = isObj(src.familiarity) ? src.familiarity : {}
  const aff = isObj(src.affinity) ? src.affinity : {}
  const mood = isObj(src.mood) ? src.mood : {}
  return {
    familiarity: {
      gainScale: clamp(fam.gainScale === undefined ? 40 : fam.gainScale, 1, 500),
      dailyGainCap: clamp(fam.dailyGainCap === undefined ? 4 : fam.dailyGainCap, 0, 50),
      graceDays: clampInt(fam.graceDays === undefined ? 21 : fam.graceDays, 0, 3650, 21),
      decayHalfLifeDays: clampInt(fam.decayHalfLifeDays === undefined ? 120 : fam.decayHalfLifeDays, 1, 3650, 120),
      floor: clamp(fam.floor === undefined ? 20 : fam.floor, 0, 100)
    },
    affinity: {
      positiveDiminish: clamp(aff.positiveDiminish === undefined ? 0.5 : aff.positiveDiminish, 0, 1),
      negativeAmplify: clamp(aff.negativeAmplify === undefined ? 0.5 : aff.negativeAmplify, 0, 2),
      graceDays: clampInt(aff.graceDays === undefined ? 14 : aff.graceDays, 0, 3650, 14),
      positiveHalfLifeDays: clampInt(aff.positiveHalfLifeDays === undefined ? 180 : aff.positiveHalfLifeDays, 1, 3650, 180),
      negativeHalfLifeDays: clampInt(aff.negativeHalfLifeDays === undefined ? 240 : aff.negativeHalfLifeDays, 1, 3650, 240),
      repairPenaltyHours: clampInt(aff.repairPenaltyHours === undefined ? 72 : aff.repairPenaltyHours, 0, 720, 72),
      repairEfficiency: clamp(aff.repairEfficiency === undefined ? 0.5 : aff.repairEfficiency, 0, 1)
    },
    mood: {
      halfLifeMin: clamp(mood.halfLifeMin === undefined ? 90 : mood.halfLifeMin, 5, 1440),
      visible: clamp(mood.visible === undefined ? 15 : mood.visible, 0, 100),
      switchMargin: clamp(mood.switchMargin === undefined ? 0.6 : mood.switchMargin, 0, 1),
      positiveMax: clamp(mood.positiveMax === undefined ? 60 : mood.positiveMax, 0, 100),
      negativeMax: clamp(mood.negativeMax === undefined ? 70 : mood.negativeMax, 0, 100),
      eventMax: clamp(mood.eventMax === undefined ? 8 : mood.eventMax, 0, 30),
      dailyCap: clamp(mood.dailyCap === undefined ? 20 : mood.dailyCap, 0, 200)
    }
  }
}

function normalizeConfig(raw) {
  const c = deepMerge(DEFAULT_CONFIG, raw || {})
  c.version = 3
  c.enabled = c.enabled !== false
  c.inject = c.inject !== false
  c.modelNotesEnabled = c.modelNotesEnabled !== false
  c.groupRosterLimit = clampInt(c.groupRosterLimit, 1, 30, 10)
  c.cardMaxChars = clampInt(c.cardMaxChars, 120, 1200, 600)
  c.privateAffinity = clamp(c.privateAffinity, -100, 100)
  c.groupAffinity = clamp(c.groupAffinity, -100, 100)
  c.privateFamiliarity = clamp(c.privateFamiliarity, 0, 100)
  c.groupFamiliarity = clamp(c.groupFamiliarity, 0, 100)
  c.ownerAliases = Array.isArray(c.ownerAliases)
    ? c.ownerAliases.map(cleanName).filter(Boolean).slice(0, 12)
    : String(c.ownerAliases || '').split(/[|,，]/).map(cleanName).filter(Boolean).slice(0, 12)
  c.ownerSenderIds = Array.isArray(c.ownerSenderIds)
    ? c.ownerSenderIds.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 12)
    : String(c.ownerSenderIds || '').split(/[|,，]/).map((x) => String(x || '').trim()).filter(Boolean).slice(0, 12)
  c.ownerPreferredName = cleanName(c.ownerPreferredName || '胡闹') || '胡闹'
  c.ownerRole = cleanText(c.ownerRole || '主人', 12) || '主人'
  c.ownerFamiliarity = clamp(c.ownerFamiliarity, 0, 100)
  c.ownerAffinity = clamp(c.ownerAffinity, -100, 100)
  c.familiarityMsgWeight = clamp(c.familiarityMsgWeight, 0, 10)
  c.familiarityDayWeight = clamp(c.familiarityDayWeight, 0, 30)
  c.seedMinMessages = clampInt(c.seedMinMessages, 1, 200, 2)
  c.stageKnown = clampInt(c.stageKnown, 1, 99, 20)
  c.stageFriend = clampInt(c.stageFriend, c.stageKnown + 1, 99, Math.max(40, c.stageKnown + 1))
  c.stageClose = clampInt(c.stageClose, c.stageFriend + 1, 100, Math.max(60, c.stageFriend + 1))
  c.stageInner = clampInt(c.stageInner, c.stageClose + 1, 100, Math.max(80, c.stageClose + 1))
  c.stageCloseAffinity = clampInt(c.stageCloseAffinity, 0, 100, 10)
  c.stageInnerAffinity = clampInt(c.stageInnerAffinity, c.stageCloseAffinity, 100, Math.max(30, c.stageCloseAffinity))
  c.stageHysteresis = clampInt(c.stageHysteresis, 0, 20, 5)
  c.curves = normalizeCurves(c.curves)
  c.curves.familiarity.floor = Math.min(c.curves.familiarity.floor, c.stageKnown)
  c.affinityEventMax = clamp(c.affinityEventMax, 0, 20)
  c.affinityDailyCap = clamp(c.affinityDailyCap, 0, 100)
  c.affinitySevereMax = clamp(c.affinitySevereMax, 0, 100)
  c.moodEffects = normalizeMoodEffects(c.moodEffects)
  c.groupBiasEnabled = c.groupBiasEnabled !== false
  c.groupBiasMin = clamp(c.groupBiasMin, 0, 5)
  c.groupBiasMax = clamp(c.groupBiasMax, 0, 5)
  c.groupBias = isObj(c.groupBias) ? c.groupBias : {}
  for (const s of STAGES) {
    c.groupBias[s.key] = clamp(c.groupBias[s.key] === undefined ? 1 : c.groupBias[s.key], c.groupBiasMin, c.groupBiasMax)
  }
  // 旧字段只做一次性迁移入口，不再参与计算；写回时清掉，避免两个真源。
  delete c.familiarityDecayDays
  delete c.familiarityDecayStep
  delete c.familiarityFloor
  delete c.affinityDecayDays
  delete c.affinityDecayStep
  delete c.moodHalfLife
  delete c.moodVisibleThreshold
  delete c.moodPositiveMax
  delete c.moodNegativeMax
  delete c.moodEventMax
  delete c.moodDailyCap
  // 标准是唯一口径：面板 / CLI 写进来的分数、曲线、联动表都在这里被重置。
  applyStandard(c)
  c.curves.familiarity.floor = Math.min(c.curves.familiarity.floor, c.stageKnown)
  return c
}

function normalizeEvents(list) {
  if (!Array.isArray(list)) return []
  return list.filter(isObj).map((e) => ({
    at: Number(e.at) || 0,
    kind: cleanText(e.kind, 20),
    delta: Number(e.delta) || 0,
    reason: cleanText(e.reason, 160),
    evidence: cleanText(e.evidence, 200),
    source: String(e.source || 'auto').slice(0, 12),
    applied: e.applied !== false
  })).slice(-30)
}

function normalizeNotes(list) {
  if (!Array.isArray(list)) return []
  return list.filter(isObj).map((n) => ({
    at: Number(n.at) || 0,
    kind: cleanText(n.kind || '备注', 12),
    text: cleanText(n.text, 200),
    source: String(n.source || 'manual').slice(0, 12)
  })).filter((n) => n.text).slice(-20)
}

// 主人识别：别名或 senderId 命中都算；只用于初始值 / 称呼 / 提示词，不改变安全规则。
function isOwnerProfile(name, senderId, config) {
  const c = config || {}
  const n = cleanName(name).toLowerCase()
  const aliases = (Array.isArray(c.ownerAliases) ? c.ownerAliases : []).map(cleanName).filter(Boolean).map((x) => x.toLowerCase())
  const ids = (Array.isArray(c.ownerSenderIds) ? c.ownerSenderIds : []).map((x) => String(x || '').trim()).filter(Boolean)
  if (n && aliases.indexOf(n) >= 0) return true
  if (senderId && ids.indexOf(String(senderId)) >= 0) return true
  return false
}

function displayNameOf(p) {
  const x = p || {}
  return cleanName(x.preferredName || x.name || x.senderId || '无名') || '无名'
}

// 主人档：面板当面聊天借哪一条。取 role / 别名命中「主人」的档里数值最高的一条；
// 一条主人档都没有时退回全部人里最高的——面板也不该凭空冒出一个陌生人。
function ownerProfileOf(rel, config, now) {
  const people = Object.values((rel && rel.people) || {})
  if (!people.length) return null
  const c = config || {}
  const owners = people.filter((p) => isOwnerProfile(p.name, p.senderId, c) || (c.ownerRole && p.role === c.ownerRole))
  const pool = owners.length ? owners : people
  let best = pool[0]
  let bestScore = -1e9
  for (const p of pool) {
    const st = stageOf(p, c, now)
    const score = st.familiarity + st.affinity
    if (score > bestScore) { bestScore = score; best = p }
  }
  return best
}

function normalizeStats(raw) {
  const s = isObj(raw) ? raw : {}
  return {
    messages: Math.max(0, Math.round(Number(s.messages) || 0)),
    days: Math.max(0, Math.round(Number(s.days) || 0)),
    mentions: Math.max(0, Math.round(Number(s.mentions) || 0)),
    replies: Math.max(0, Math.round(Number(s.replies) || 0)),
    firstAt: Number(s.firstAt) || 0,
    lastAt: Number(s.lastAt) || 0
  }
}

function normalizePerson(key, raw, config) {
  const p = isObj(raw) ? raw : {}
  const chatKey = String(p.chatKey || chatPartOfPersonKey(key))
  const parsed = parseChatKey(chatKey) || { channel: '', chatType: 'private', chatId: '' }
  const manual = isObj(p.manual) ? p.manual : {}
  const baseFam = numOrNull(p.familiarityBase)
  const baseAff = numOrNull(p.affinityBase)
  const group = parsed.chatType === 'group'
  const owner = isOwnerProfile(p.name || p.senderName || '', p.senderId || '', config)
  const stats = normalizeStats(p.stats)
  const famAt = Number(p.familiarityAt) || stats.lastAt || Number(p.updatedAt) || 0
  const affAt = Number(p.affinityAt) || stats.lastAt || Number(p.updatedAt) || 0
  return {
    chatKey,
    channel: normalizeChannel(p.channel || parsed.channel),
    chatType: parsed.chatType === 'group' ? 'group' : 'private',
    chatId: String(p.chatId || parsed.chatId),
    senderId: String(p.senderId || ''),
    name: cleanName(p.name || p.senderName || ''),
    preferredName: cleanName(p.preferredName || (owner ? config.ownerPreferredName : '')),
    role: cleanText(p.role || (owner ? config.ownerRole : ''), 12),
    aliases: Array.isArray(p.aliases) ? p.aliases.map(cleanName).filter(Boolean).slice(0, 8) : [],
    familiarityBase: clamp(baseFam === null ? (numOrNull(p.familiarity) === null ? (group ? config.groupFamiliarity : config.privateFamiliarity) : p.familiarity) : baseFam, 0, 100),
    affinityBase: clamp(baseAff === null ? (numOrNull(p.affinity) === null ? (group ? config.groupAffinity : config.privateAffinity) : p.affinity) : baseAff, -100, 100),
    manual: {
      familiarity: numOrNull(manual.familiarity),
      affinity: numOrNull(manual.affinity)
    },
    tags: Array.isArray(p.tags) ? p.tags.map((t) => cleanText(t, 16)).filter(Boolean).slice(0, 8) : [],
    notes: normalizeNotes(p.notes),
    stats,
    events: normalizeEvents(p.events),
    lastStage: String(p.lastStage || ''),
    lockUntil: Number(p.lockUntil) || 0,
    repairUntil: Number(p.repairUntil) || 0,
    familiarityAt: famAt,
    affinityAt: affAt,
    familiarityGainDay: String(p.familiarityGainDay || ''),
    familiarityGainToday: clamp(p.familiarityGainToday || 0, 0, 100),
    familiaritySeeded: p.familiaritySeeded === true,
    createdAt: Number(p.createdAt) || Date.now(),
    updatedAt: Number(p.updatedAt) || Date.now()
  }
}

function normalizeRelations(raw) {
  const src = isObj(raw) ? raw : {}
  const config = normalizeConfig(src.config)
  const out = { version: 3, updatedAt: Number(src.updatedAt) || 0, config, people: {}, chats: {} }
  for (const [key, item] of Object.entries(isObj(src.people) ? src.people : {})) {
    if (!key || !isObj(item)) continue
    out.people[String(key)] = normalizePerson(key, item, config)
  }
  // chats 是 people 的派生索引，读的时候也重建，避免手改 / 旧文件只剩 people 时面板显示 0 个聊天。
  out.chats = buildChatsMap(out.people)
  return out
}

// chats 索引：只存指针 + 快照，渲染和插件都不用全表扫；people 是唯一真源。
function buildChatsMap(people) {
  const out = {}
  for (const [key, p] of Object.entries(people || {})) {
    const chatKey = p.chatKey || chatPartOfPersonKey(key)
    if (!chatKey) continue
    if (!out[chatKey]) out[chatKey] = { members: [], rosterUpdatedAt: Date.now() }
    out[chatKey].members.push({
      key,
      name: p.name || p.senderId || '',
      familiarity: p.familiarityBase,
      affinity: p.affinityBase,
      lastAt: p.stats.lastAt
    })
  }
  for (const chat of Object.values(out)) {
    chat.members.sort((a, b) => (Number(b.familiarity) - Number(a.familiarity)) || (Number(b.affinity) - Number(a.affinity)))
  }
  return out
}

function normalizeMood(raw) {
  const src = isObj(raw) ? raw : {}
  const m = isObj(src.mood) ? src.mood : {}
  const label = MOOD_LABELS[String(m.label || '')] ? String(m.label) : '平静'
  const conf = MOOD_LABELS[label]
  return {
    version: 3,
    updatedAt: Number(src.updatedAt) || 0,
    mood: {
      label,
      baseIntensity: clamp(m.baseIntensity === undefined ? (m.intensity || 0) : m.baseIntensity, 0, 100),
      valence: Number.isFinite(Number(m.valence)) ? clamp(m.valence, -1, 1) : conf.valence,
      energy: Number.isFinite(Number(m.energy)) ? clamp(m.energy, 0, 1) : conf.energy,
      cause: cleanText(m.cause, 160),
      source: String(m.source || '').slice(0, 12),
      since: Number(m.since) || 0,
      until: Number(m.until) || 0,
      halfLife: clamp(m.halfLife || 90, 5, 1440)
    },
    events: normalizeEvents(src.events),
    perChat: isObj(src.perChat) ? src.perChat : {}
  }
}

// ---------- 关系 / 情绪的有效值 ----------

function curveOf(config, name) {
  const c = (config && config.curves) || {}
  const fallback = (DEFAULT_CONFIG.curves && DEFAULT_CONFIG.curves[name]) || {}
  return Object.assign({}, fallback, isObj(c[name]) ? c[name] : {})
}

// 熟悉度曲线：先饱和上升，再 21 天宽限后指数回落，floor 只防掉成生人。
function effectiveFamiliarity(p, config, now) {
  const manual = p && p.manual ? p.manual.familiarity : null
  if (manual !== null && manual !== undefined) return clamp(manual, 0, 100)
  const base = clamp(p && p.familiarityBase, 0, 100)
  const curve = curveOf(config, 'familiarity')
  const floor = clamp(curve.floor, 0, 100)
  const last = Number((p && p.familiarityAt) || (p && p.stats && p.stats.lastAt) || 0)
  if (!last || base <= floor) return base
  const days = Math.max(0, (Number(now || Date.now()) - last) / 86400000)
  if (days <= curve.graceDays) return base
  const remain = base - floor
  const decayed = floor + remain * Math.pow(2, -(days - curve.graceDays) / Math.max(1, curve.decayHalfLifeDays))
  return clamp(decayed, floor, 100)
}

// 好感曲线：自然回落只向 0 走，正负半衰期分开；不穿 0。
function effectiveAffinity(p, config, now) {
  const manual = p && p.manual ? p.manual.affinity : null
  if (manual !== null && manual !== undefined) return clamp(manual, -100, 100)
  const base = clamp(p && p.affinityBase, -100, 100)
  const curve = curveOf(config, 'affinity')
  const last = Number((p && p.affinityAt) || (p && p.stats && p.stats.lastAt) || 0)
  if (!last || base === 0) return base
  const days = Math.max(0, (Number(now || Date.now()) - last) / 86400000)
  if (days <= curve.graceDays) return base
  const halfLife = base > 0 ? curve.positiveHalfLifeDays : curve.negativeHalfLifeDays
  const decayed = base * Math.pow(2, -(days - curve.graceDays) / Math.max(1, halfLife))
  return clamp(decayed, -100, 100)
}

// 熟悉度单次增量：d = 消息权重×新增消息 + 互动日权重×新增互动日；100 是天花板，越近越难涨。
function familiarityGain(current, dose, config, room) {
  const curve = curveOf(config, 'familiarity')
  const d = Math.max(0, Number(dose) || 0)
  if (d <= 0) return 0
  const cap = clamp(curve.dailyGainCap, 0, 50)
  const roomToday = Math.max(0, Math.min(100, Number(room === undefined ? cap : room)))
  if (roomToday <= 0) return 0
  const base = clamp(current, 0, 100)
  const raw = (100 - base) * (1 - Math.exp(-d / Math.max(1, curve.gainScale)))
  return clamp(Math.min(raw, roomToday, cap), 0, 100)
}

// 好感非对称增益：越高越难涨、越高越容易跌；严重负向固定从重。
function affinityStep(current, delta, config, kind) {
  const curve = curveOf(config, 'affinity')
  const d = Number(delta) || 0
  if (!d) return 0
  const cur = clamp(current, -100, 100)
  if (kind === 'severe') return d
  if (d > 0) return d * (1 - curve.positiveDiminish * Math.max(cur, 0) / 100)
  return d * (1 + curve.negativeAmplify * Math.max(cur, 0) / 100)
}

function famThreshold(i, config) {
  return [0, config.stageKnown, config.stageFriend, config.stageClose, config.stageInner][i] || 0
}

function famBandIndex(fam, config) {
  for (let i = FAM_BANDS.length - 1; i >= 0; i--) {
    if (fam >= famThreshold(i, config)) return i
  }
  return 0
}

function stageOf(p, config, now) {
  config = normalizeConfig(config || {})
  const familiarity = effectiveFamiliarity(p, config, now)
  const affinity = effectiveAffinity(p, config, now)
  let key = ''
  let gated = false
  if (affinity <= -30) key = 'hate'
  else if (affinity < 0) key = 'cold'
  else {
    let idx = famBandIndex(familiarity, config)
    if (idx >= 4 && affinity < config.stageInnerAffinity) { idx = 3; gated = true }
    else if (idx >= 3 && affinity < config.stageCloseAffinity) { idx = 2; gated = true }
    const prevIdx = FAM_BANDS.findIndex((b) => b.key === p.lastStage)
    // 手动锁定的值直接按当前数值定档，不被滞回卡在旧档；滞回只用于自动涨落。
    const manualLocked = !!(p.manual && (p.manual.familiarity !== null || p.manual.affinity !== null))
    if (!gated && !manualLocked && prevIdx >= 0) {
      const hyst = Number(config.stageHysteresis) || 0
      if (idx > prevIdx && familiarity < famThreshold(idx, config) + hyst) idx = prevIdx
      else if (idx < prevIdx && familiarity > famThreshold(prevIdx, config) - hyst) idx = prevIdx
    }
    key = FAM_BANDS[idx].key
  }
  const meta = STAGES.find((s) => s.key === key) || STAGES[2]
  return {
    key: meta.key,
    label: meta.label,
    familiarity: Math.round(familiarity * 10) / 10,
    affinity: Math.round(affinity * 10) / 10,
    rawFamiliarity: p.familiarityBase,
    rawAffinity: p.affinityBase,
    manual: p.manual,
    decayed: {
      familiarity: Math.max(0, Math.round((p.familiarityBase - familiarity) * 10) / 10),
      affinity: Math.abs(Math.round((p.affinityBase - affinity) * 10) / 10)
    }
  }
}

function moodUntil(mood, config, now) {
  const curve = curveOf(config, 'mood')
  const base = clamp(mood.baseIntensity, 0, 100)
  const threshold = Math.max(1, Number(curve.visible) || 15)
  if (base <= threshold) return 0
  const half = clamp(mood.halfLife || curve.halfLifeMin, 5, 1440)
  const minutes = half * Math.log2(base / threshold)
  return Number(now || Date.now()) + minutes * 60000
}

function effectiveMood(mood, config, now) {
  const curve = curveOf(config, 'mood')
  const m = mood && mood.mood ? mood.mood : {}
  const half = clamp(m.halfLife || curve.halfLifeMin, 5, 1440)
  const since = Number(m.since) || 0
  const elapsed = since ? Math.max(0, (Number(now || Date.now()) - since) / 60000) : 0
  const base = clamp(m.baseIntensity, 0, 100)
  const intensity = base > 0 ? base * Math.pow(0.5, elapsed / half) : 0
  // 阈值比较用「显示精度」的值：否则 6 分刚到线，衰减几毫秒就成 5.9999 又掉回平静。
  const shownIntensity = Math.round(intensity * 10) / 10
  const visible = shownIntensity >= Number(curve.visible || 15)
  const label = visible && MOOD_LABELS[m.label] ? m.label : '平静'
  const meta = MOOD_LABELS[label] || MOOD_LABELS['平静']
  const until = moodUntil({ baseIntensity: intensity, halfLife: half, label }, config, now)
  return {
    label,
    intensity: shownIntensity,
    baseIntensity: base,
    valence: visible ? Number(m.valence !== undefined ? m.valence : meta.valence) : 0,
    energy: visible ? Number(m.energy !== undefined ? m.energy : meta.energy) : meta.energy,
    cause: cleanText(m.cause, 160),
    source: m.source || '',
    since,
    until,
    halfLife: half,
    remainingMin: until ? Math.max(0, Math.round((until - Number(now || Date.now())) / 60000)) : 0,
    visible
  }
}

// 未来曲线：只按锚点 + 目标时间算，不跑后台 tick；面板和 CLI 都用同一套。
function forecastCurves(p, config, now, days) {
  const pts = Array.isArray(days) && days.length ? days : [0, 1, 7, 30, 90]
  const at = Number(now || Date.now())
  return pts.map((d) => {
    const t = at + Number(d) * 86400000
    const stage = stageOf(p, config, t)
    return {
      days: Number(d),
      at: t,
      familiarity: stage.familiarity,
      affinity: stage.affinity,
      stage: stage.key,
      stageLabel: stage.label
    }
  })
}

function forecastMood(moodData, config, now, days) {
  const pts = Array.isArray(days) && days.length ? days : [0, 1, 7, 30, 90]
  const at = Number(now || Date.now())
  return pts.map((d) => {
    const t = at + Number(d) * 86400000
    const eff = effectiveMood(moodData, config, t)
    return { days: Number(d), at: t, label: eff.label, intensity: eff.intensity, visible: eff.visible }
  })
}

// 把当前情绪折算成各通道能直接执行的表达参数。
// limits.maxChars / maxSentences 是通道自己的硬上限；情绪表只在这个上限内再收，不会放宽。
function moodPlan(moodEff, config, limits) {
  const cfg = isObj(config) ? config : {}
  const l = isObj(limits) ? limits : {}
  const source = isObj(moodEff) ? moodEff : {}
  const label = source.visible && MOOD_LABELS[source.label] ? source.label : '平静'
  const table = isObj(cfg.moodEffects) ? cfg.moodEffects : DEFAULT_MOOD_EFFECTS
  const effect = isObj(table[label]) ? table[label] : (DEFAULT_MOOD_EFFECTS[label] || DEFAULT_MOOD_EFFECTS['平静'])
  const channelMax = clampInt(l.maxChars, 0, 300, 0)
  const channelSentences = clampInt(l.maxSentences, 0, 10, 0)
  const moodMax = clampInt(effect.maxChars, 0, 300, 0)
  const moodSentences = clampInt(effect.maxSentences, 0, 10, 0)
  const maxChars = channelMax > 0 && moodMax > 0 ? Math.min(channelMax, moodMax) : (channelMax || moodMax)
  const maxSentences = channelSentences > 0 && moodSentences > 0 ? Math.min(channelSentences, moodSentences) : (channelSentences || moodSentences)
  const emojiFactor = clamp(effect.emojiFactor, 0, 2)
  const stickerFactor = clamp(effect.stickerFactor, 0, 2)
  const voiceFactor = clamp(effect.voiceFactor, 0, 2)
  const groupFactor = clamp(effect.groupFactor, 0, 2)
  return {
    label,
    visible: !!source.visible,
    intensity: Number(source.intensity) || 0,
    maxChars,
    maxSentences,
    emojiFactor,
    stickerFactor,
    stickerAllowed: stickerFactor > 0,
    voiceFactor,
    voiceAllowed: voiceFactor > 0,
    groupFactor,
    cause: source.cause || ''
  }
}

// 合并关系档位与情绪状态：长度/句数取更严，概率类系数相乘。
// 只给「通道出站」用来截断；面板当面聊天不做硬截断（写报告、代码不该被 110 字砍掉）。
function composeReplyPlan(args) {
  const a = args || {}
  const config = normalizeConfig(a.config || {})
  const rp = relationPlan(a.stageKey)
  const moodEff = isObj(a.moodEff) ? a.moodEff : { visible: false, label: '平静', intensity: 0, valence: 0, energy: 0.35, cause: '' }
  const limits = isObj(a.limits) ? a.limits : {}
  const mp = moodPlan(moodEff, config, limits)
  const pick = (x, y, z) => {
    const xs = [x, y, z].map((v) => Number(v) || 0).filter((v) => v > 0)
    return xs.length ? Math.min.apply(null, xs) : 0
  }
  // 没给档位（= 不知道对谁）时完全按旧的情绪行为走；
  // 给了档位且情绪不可见（平静）时，「平静」的 60 字 / 2 句只是基线不是限制，要让位给关系档位。
  const hasRelation = !!rp.stage
  const moodChars = hasRelation && !mp.visible ? (Number(limits.maxChars) || 0) : mp.maxChars
  const moodSent = hasRelation && !mp.visible ? (Number(limits.maxSentences) || 0) : mp.maxSentences
  return {
    label: mp.label,
    visible: mp.visible,
    intensity: mp.intensity,
    stage: rp.stage,
    stageNote: rp.note,
    maxChars: pick(moodChars, rp.maxChars, 0),
    maxSentences: pick(moodSent, rp.maxSentences, 0),
    emojiFactor: clamp(mp.emojiFactor * rp.emojiFactor, 0, 2),
    stickerFactor: clamp(mp.stickerFactor * rp.stickerFactor, 0, 2),
    stickerAllowed: mp.stickerAllowed !== false && rp.stickerFactor > 0,
    voiceFactor: clamp(mp.voiceFactor * rp.voiceFactor, 0, 2),
    voiceAllowed: mp.voiceAllowed !== false && rp.voiceFactor > 0,
    groupFactor: clamp(mp.groupFactor, 0, 2),
    initiative: rp.initiative,
    tease: rp.tease,
    address: rp.address,
    care: rp.care,
    cause: mp.cause || ''
  }
}

// 关系行：既说人话（怎么对她），也给可执行上限（程序会照着截）。
// 情绪可见时再叠一层「本轮」补充；关系是慢变量，始终显示。
function stageGuide(stageKey, moodEff, plan, relation) {
  const rp = relation || relationPlan(stageKey)
  let g = STAGE_GUIDE[stageKey] || STAGE_GUIDE.stranger
  const merged = plan || {}
  const sentences = Number(merged.maxSentences || rp.maxSentences || 0)
  if (sentences) g = g.replace(/^\d+[–-]\d+\s*句[；;]?\s*/, '最多 ' + sentences + ' 句；')
  const bits = []
  if (merged.maxChars || rp.maxChars) bits.push('≤' + (merged.maxChars || rp.maxChars) + ' 字')
  bits.push(initiativeText(rp.initiative))
  bits.push(teaseText(rp.tease))
  bits.push(ADDRESS_TEXT[rp.address] || ADDRESS_TEXT.none)
  bits.push(careText(rp.care))
  if (merged.emojiFactor !== undefined && Number(merged.emojiFactor) <= 0) bits.push('不发 emoji')
  if (merged.stickerAllowed === false) bits.push('不发贴纸')
  if (merged.voiceAllowed === false) bits.push('不发语音')
  g = g.replace(/[。；]\s*$/, '') + '。关系参数：' + bits.join('｜') + '。'
  if (Number(merged.groupFactor) < 1) g += ' 群聊接话更克制。'
  return g
}

module.exports = {
  DATA_DIR,
  REL_FILE,
  MOOD_FILE,
  SESSIONS_FILE,
  defaultDshHome,
  DEFAULT_MOOD_EFFECTS,
  DEFAULT_CONFIG,
  STANDARD_LOCKED_KEYS,
  applyStandard,
  STAGES,
  FAM_BANDS,
  STAGE_GUIDE,
  STAGE_PLAN,
  NEUTRAL_RELATION_PLAN,
  ADDRESS_TEXT,
  STAGE_TONE,
  MOOD_TONE,
  famToneText,
  toneOf,
  toneLines,
  initiativeText,
  teaseText,
  careText,
  relationPlan,
  MOOD_STANDARD_DELTA,
  MOOD_SIGNALS,
  MOOD_LABELS,
  normalizeMoodEffects,
  clone,
  isObj,
  clamp,
  clampInt,
  numOrNull,
  deepMerge,
  readJson,
  atomicWrite,
  normalizeChannel,
  channelLabel,
  chatKeyOf,
  parseChatKey,
  cleanName,
  cleanText,
  normName,
  personSenderKey,
  personKeyOf,
  chatPartOfPersonKey,
  localDay,
  nowIso,
  normalizeCurves,
  normalizeConfig,
  normalizeEvents,
  normalizeNotes,
  isOwnerProfile,
  displayNameOf,
  ownerProfileOf,
  normalizeStats,
  normalizePerson,
  normalizeRelations,
  buildChatsMap,
  normalizeMood,
  curveOf,
  effectiveFamiliarity,
  effectiveAffinity,
  familiarityGain,
  affinityStep,
  famThreshold,
  famBandIndex,
  stageOf,
  moodUntil,
  effectiveMood,
  forecastCurves,
  forecastMood,
  moodPlan,
  composeReplyPlan,
  stageGuide
}
