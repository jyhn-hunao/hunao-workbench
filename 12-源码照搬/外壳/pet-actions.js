'use strict';

// pet-actions.js — 用户口头动作 → dsh-pet 现有动画的唯一对照表（2026-11-30）
//
// 只做两件事：
//   1. 收全 assets/webm 里的 114 个真实动作名，用户说全名就能直接播；
//   2. 给常用动作补语义别名（“跳个舞”→轻快摇摆舞，“放烟花”→放烟花），
//      不另造动画名，不在动作导演里散落一堆 if。
//
// 边界：本表只返回动作名，不判断作息 / 情绪 / 是否在休息；这些仍由 pet-behavior.js 决定。

const ACTION_NAMES = [
  '被落叶淹没', '被鼠标拖拽悬空反馈', '被吓一跳', '变鸽子', '侧身急躁跑', '插茱萸赏菊', '拆礼物',
  '超大伸懒腰', '晨间刷牙', '吃白饭', '吃冰淇淋融化', '吃大闸蟹', '吃饭·碗饭', '吃饭团', '吃饺子',
  '吃腊八粥', '吃年糕', '吃青团', '吃汤圆', '吃糖葫芦', '吃晚餐', '吃午餐', '吃西瓜', '吃早餐',
  '吃长寿面', '吃重阳糕', '吃粽子', '吃Token', '抽陀螺', '穿针乞巧', '吹笛子', '吹气球',
  '打瞌睡被惊醒', '大口吃零食', '待机呼吸休闲', '荡秋千', '点击回应-傲娇生气', '点击回应-害羞惊讶',
  '点击回应-开心跃动', '点击回应-挠痒咯咯笑', '点击回应-元气挥手', '东张西望', '动物环绕',
  '堆雪人', '放风筝', '放河灯', '放孔明灯', '放烟花', '工作状态-垂头叹气冒汗', '工作状态-忙碌点按',
  '工作状态-清点归档', '工作状态-雀跃庆祝', '工作状态-思考冒泡', '工作状态-原地踱步张望',
  '哈欠连天', '蝴蝶蜜蜂环绕头顶开花', '鲸鱼吐泡泡特效', '开心小跑', '可爱宅舞', '蓝鲸现世', '撸猫',
  '萌化小幽灵', '女仆屈膝礼仪', '螃蟹走路', '凭空生花', '扑克魔术', '期待开饭', '骑木马', '轻快记录',
  '轻快摇摆舞', '三球抛接', '深度思考碎碎念', '是啊，吃什么', '收红包', '涮火锅', '睡觉-开始',
  '睡觉-起来', '睡觉-循环', '碎碎念-擦桌碎碎念', '碎碎念-对屏碎碎念', '碎碎念-发呆碎碎念',
  '讨糖南瓜灯', '踢毽子', '偷吃零食被抓住', '玩水枪', '玩游戏气急败坏', '舞狮头',
  '小幅度原地360度旋转展示', '小提琴演奏', '下五子棋', '写代码', '写福字', '摇扇纳凉', '用鲸鱼尾巴拍打地面',
  '优雅女仆舞', '悠闲哼歌', '余额-袋空如洗', '余额-分文不剩', '余额-金袋叮当', '余额-钱袋满溢',
  '余额-钱袋如常', '余额-数金皱眉', '原地蹲下玩玩具汽车', '原地漂浮踏步', '原地敲击桌面互动',
  '原地跳跃抓碎头顶物品', '原地小憩沉眠', '原地重力下蹲压缩', '原地专心玩魔方', '原地左转奔跑',
  '照镜子', '整体换装试色', '中秋赏月吃月饼', '装点圣诞树'
];

const ACTION_INTENTS = [
  { id: 'stretch', label: '伸懒腰', anim: '超大伸懒腰', cues: ['伸懒腰', '伸个懒腰', '伸一下懒腰', '伸展', '撑一下'] },
  { id: 'yawn', label: '打哈欠', anim: '哈欠连天', cues: ['打哈欠', '哈欠', '困得打哈欠'] },
  { id: 'dance', label: '跳舞', anim: '轻快摇摆舞', cues: ['跳舞', '跳个舞', '跳一支舞', '跳一个', '跳一段', '来段舞', '摇摆', '扭两下'] },
  { id: 'cute_dance', label: '宅舞', anim: '可爱宅舞', cues: ['宅舞', '可爱舞', '卖萌舞'] },
  { id: 'spin', label: '转圈', anim: '小幅度原地360度旋转展示', cues: ['转圈', '转一个', '旋转', '转个身'] },
  { id: 'sing', label: '唱歌', anim: '悠闲哼歌', cues: ['唱歌', '唱首歌', '哼歌', '唱一个', '来首歌'] },
  { id: 'mirror', label: '照镜子', anim: '照镜子', cues: ['照镜子', '看看自己', '照照'] },
  { id: 'dress', label: '换装', anim: '整体换装试色', cues: ['换装', '换衣服', '试衣服', '换套衣服', '试色'] },
  { id: 'bow', label: '行礼', anim: '女仆屈膝礼仪', cues: ['行礼', '鞠躬', '屈膝', '问好'] },
  { id: 'wave', label: '挥手', anim: '点击回应-元气挥手', cues: ['挥手', '招手', '打招呼', '招招手', '再见', '拜拜'] },
  { id: 'happy', label: '开心', anim: '点击回应-开心跃动', cues: ['开心', '高兴', '乐一个', '笑一个'] },
  { id: 'shy', label: '害羞', anim: '点击回应-害羞惊讶', cues: ['害羞', '不好意思', '脸红', '惊讶'] },
  { id: 'angry', label: '傲娇生气', anim: '点击回应-傲娇生气', cues: ['生气', '傲娇', '气鼓鼓', '哼一声'] },
  { id: 'tickle', label: '挠痒', anim: '点击回应-挠痒咯咯笑', cues: ['挠痒', '挠痒痒', '痒'] },
  { id: 'tail', label: '拍尾巴', anim: '用鲸鱼尾巴拍打地面', cues: ['摇尾巴', '尾巴', '拍尾巴'] },
  { id: 'run', label: '小跑', anim: '开心小跑', cues: ['跑两步', '跑一圈', '跑跑', '小跑'] },
  { id: 'jump', label: '跳一下', anim: '原地跳跃抓碎头顶物品', cues: ['跳一下', '跳跳', '蹦一下', '蹦蹦'] },
  { id: 'cat', label: '撸猫', anim: '撸猫', cues: ['撸猫', '摸猫', '吸猫', '猫猫'] },
  { id: 'magic', label: '变魔术', anim: '扑克魔术', cues: ['变魔术', '魔术', '变个戏法'] },
  { id: 'code', label: '写代码', anim: '写代码', cues: ['写代码', '敲代码', '码代码'] },
  { id: 'clean', label: '擦桌子', anim: '碎碎念-擦桌碎碎念', cues: ['擦桌子', '擦桌', '打扫', '收拾'] },
  { id: 'daze', label: '发呆', anim: '碎碎念-发呆碎碎念', cues: ['发呆', '愣神', '放空'] },
  { id: 'think', label: '思考', anim: '深度思考碎碎念', cues: ['思考', '想事情', '动脑子'] },
  { id: 'busy', label: '忙起来', anim: '工作状态-忙碌点按', cues: ['忙起来', '开始工作', '干活'] },
  { id: 'celebrate', label: '庆祝', anim: '工作状态-雀跃庆祝', cues: ['庆祝', '成了', '搞定', '成功了'] },
  { id: 'sigh', label: '叹气', anim: '工作状态-垂头叹气冒汗', cues: ['叹气', '唉声叹气', '发愁'] },
  { id: 'pace', label: '踱步', anim: '工作状态-原地踱步张望', cues: ['踱步', '来回走', '转悠'] },
  { id: 'archive', label: '清点归档', anim: '工作状态-清点归档', cues: ['归档', '清点', '整理文件'] },
  { id: 'bubble', label: '吐泡泡', anim: '鲸鱼吐泡泡特效', cues: ['吐泡泡', '泡泡'] },
  { id: 'flower', label: '生花', anim: '凭空生花', cues: ['变花', '开花', '生花', '送花'] },
  { id: 'balloon', label: '吹气球', anim: '吹气球', cues: ['吹气球', '气球'] },
  { id: 'flute', label: '吹笛子', anim: '吹笛子', cues: ['吹笛', '笛子'] },
  { id: 'violin', label: '拉小提琴', anim: '小提琴演奏', cues: ['小提琴', '拉琴'] },
  { id: 'chess', label: '下棋', anim: '下五子棋', cues: ['下棋', '五子棋', '来盘棋'] },
  { id: 'rubik', label: '玩魔方', anim: '原地专心玩魔方', cues: ['魔方', '玩魔方'] },
  { id: 'toycar', label: '玩玩具车', anim: '原地蹲下玩玩具汽车', cues: ['玩具车', '小汽车', '玩车'] },
  { id: 'watergun', label: '玩水枪', anim: '玩水枪', cues: ['水枪', '滋水'] },
  { id: 'scare', label: '吓一跳', anim: '被吓一跳', cues: ['吓一跳', '害怕', '吓死'] },
  { id: 'ghost', label: '小幽灵', anim: '萌化小幽灵', cues: ['小幽灵', '幽灵', '扮鬼'] },
  { id: 'pigeon', label: '变鸽子', anim: '变鸽子', cues: ['变鸽子', '鸽子'] },
  { id: 'whale', label: '蓝鲸现世', anim: '蓝鲸现世', cues: ['蓝鲸', '鲸鱼', '现出原形'] },
  { id: 'fireworks', label: '放烟花', anim: '放烟花', cues: ['放烟花', '烟花'] },
  { id: 'snowman', label: '堆雪人', anim: '堆雪人', cues: ['堆雪人', '雪人'] },
  { id: 'kite', label: '放风筝', anim: '放风筝', cues: ['放风筝', '风筝'] },
  { id: 'lantern', label: '放河灯', anim: '放河灯', cues: ['放河灯', '河灯'] },
  { id: 'sky_lantern', label: '放孔明灯', anim: '放孔明灯', cues: ['放孔明灯', '孔明灯'] },
  { id: 'swing', label: '荡秋千', anim: '荡秋千', cues: ['荡秋千', '秋千'] },
  { id: 'shuttlecock', label: '踢毽子', anim: '踢毽子', cues: ['踢毽子', '毽子'] },
  { id: 'top', label: '抽陀螺', anim: '抽陀螺', cues: ['抽陀螺', '陀螺'] },
  { id: 'fan', label: '摇扇纳凉', anim: '摇扇纳凉', cues: ['摇扇', '扇风', '好热', '热死了'] },
  { id: 'money', label: '数钱', anim: '余额-数金皱眉', cues: ['数钱', '数金', '查余额'] },
  { id: 'rich', label: '有钱', anim: '余额-钱袋满溢', cues: ['有钱', '发财', '钱袋满'] },
  { id: 'poor', label: '没钱', anim: '余额-袋空如洗', cues: ['没钱', '穷', '袋空'] },
  { id: 'redpacket', label: '收红包', anim: '收红包', cues: ['红包', '收红包'] },
  { id: 'gift', label: '拆礼物', anim: '拆礼物', cues: ['拆礼物', '礼物'] },
  { id: 'candy', label: '讨糖', anim: '讨糖南瓜灯', cues: ['讨糖', '要糖', '万圣节', '南瓜灯'] },
  { id: 'christmas', label: '圣诞树', anim: '装点圣诞树', cues: ['圣诞', '圣诞树', '圣诞节'] },
  { id: 'moon', label: '赏月', anim: '中秋赏月吃月饼', cues: ['赏月', '中秋', '月饼', '月亮'] },
  { id: 'dumpling', label: '吃饺子', anim: '吃饺子', cues: ['吃饺子', '饺子'] },
  { id: 'ricecake', label: '吃年糕', anim: '吃年糕', cues: ['年糕'] },
  { id: 'tangyuan', label: '吃汤圆', anim: '吃汤圆', cues: ['汤圆', '元宵'] },
  { id: 'zongzi', label: '吃粽子', anim: '吃粽子', cues: ['粽子'] },
  { id: 'icecream', label: '吃冰淇淋', anim: '吃冰淇淋融化', cues: ['冰淇淋', '雪糕'] },
  { id: 'crab', label: '吃大闸蟹', anim: '吃大闸蟹', cues: ['大闸蟹', '吃螃蟹'] },
  { id: 'watermelon', label: '吃西瓜', anim: '吃西瓜', cues: ['西瓜'] },
  { id: 'hotpot', label: '涮火锅', anim: '涮火锅', cues: ['火锅', '涮锅'] },
  { id: 'snack', label: '吃零食', anim: '大口吃零食', cues: ['零食', '吃零食'] },
  { id: 'steal_snack', label: '偷吃零食', anim: '偷吃零食被抓住', cues: ['偷吃', '偷吃零食'] },
  { id: 'brush', label: '刷牙', anim: '晨间刷牙', cues: ['刷牙', '洗漱'] },
  { id: 'eat', label: '吃饭', anim: '吃饭·碗饭', cues: ['吃饭', '干饭', '开饭', '吃东西', '吃点', '饿了', '饿', '想吃', '来点饭', '扒饭'] },
  { id: 'breakfast', label: '吃早餐', anim: '吃早餐', cues: ['吃早餐', '早饭'] },
  { id: 'lunch', label: '吃午餐', anim: '吃午餐', cues: ['吃午饭', '午餐', '中饭'] },
  { id: 'dinner', label: '吃晚餐', anim: '吃晚餐', cues: ['吃晚饭', '晚餐'] },
  { id: 'rice', label: '吃白饭', anim: '吃白饭', cues: ['白饭', '白米饭', '米饭'] },
  { id: 'record', label: '记录', anim: '轻快记录', cues: ['记录', '写笔记', '记一下'] },
  { id: 'newyear', label: '写福字', anim: '写福字', cues: ['写福字', '福字', '过年'] },
  { id: 'poker', label: '扑克魔术', anim: '扑克魔术', cues: ['扑克', '变牌'] },
  { id: 'juggling', label: '抛球', anim: '三球抛接', cues: ['抛球', '杂耍', '三个球'] },
  { id: 'horse', label: '骑木马', anim: '骑木马', cues: ['木马', '骑木马'] },
  { id: 'crabwalk', label: '螃蟹走路', anim: '螃蟹走路', cues: ['螃蟹走路', '横着走'] },
  { id: 'march', label: '原地踏步', anim: '原地漂浮踏步', cues: ['原地踏步', '踏步'] },
  { id: 'left_run', label: '左转跑', anim: '原地左转奔跑', cues: ['左转跑', '绕圈跑'] },
  { id: 'squash', label: '蹲下压缩', anim: '原地重力下蹲压缩', cues: ['蹲下', '压缩'] },
  { id: 'knock', label: '敲桌面', anim: '原地敲击桌面互动', cues: ['敲桌面', '敲桌子'] },
  { id: 'token', label: '吃Token', anim: '吃Token', cues: ['吃token', '吃Token'] },
  { id: 'expect_food', label: '期待开饭', anim: '期待开饭', cues: ['期待开饭', '等开饭'] }
];

const STRIP = /[\s，。！？、,.!?;；:："'“”‘’（）()\[\]【】…~～·\-—_]/g;
const VETO = ['不想', '不要', '不用', '不喜欢', '不爱', '不会', '不能', '不敢', '没心情', '懒得', '没空', '别跳', '别吃', '别唱', '别放', '别玩', '别表演', '别来', '别闹', '别动'];

function compact(v) {
  return String(v || '').replace(STRIP, '').toLowerCase();
}

const NAME_INDEX = ACTION_NAMES.map(function (name) {
  return { name: name, key: compact(name) };
});

function actionOf(text) {
  const t = compact(text);
  if (!t) return null;
  if (VETO.some(function (v) { return t.includes(v); })) return null;

  // 1. 用户直接说全名（允许“来个 / 给我”这类前缀）：取最长命中，避免短名抢长名。
  let exact = null;
  for (const item of NAME_INDEX) {
    if (item.key && t.includes(item.key) && (!exact || item.key.length > exact.key.length)) exact = item;
  }
  if (exact) return { id: 'name:' + exact.name, label: exact.name, anim: exact.name };

  // 2. 语义别名：按表顺序命中最具体的；表里的 anim 都必须真实存在。
  for (const rule of ACTION_INTENTS) {
    if (rule.cues.some(function (c) { return t.includes(compact(c)); })) {
      return { id: rule.id, label: rule.label, anim: rule.anim };
    }
  }
  return null;
}

module.exports = {
  ACTION_NAMES: ACTION_NAMES,
  ACTION_INTENTS: ACTION_INTENTS,
  actionOf: actionOf
};
