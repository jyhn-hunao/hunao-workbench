// 出站闸门 · 检测与媒体策略（从 outbound-gate.js 按自洽边界搬出）
//
// 纯判定：文本命中 / 打码 / 媒体白名单。配置归一化与路径常量由 createPolicy 注入。
function createPolicy(ctx) {
  const { fs, path, DATA_DIR, stickerSvc, petMemes, normalizeConfig, DEFAULT_CONFIG } = ctx
const IMAGE_RE = /\.(?:png|jpg|jpeg|gif|webp)$/i;

// 媒体白名单（2026-11-19，2026-12-02 移到模块级）：语音、表情包和正文走同一条闸门。
// 只允许工作台自己掌握的媒体：语音必须在 QQ能力\voice 下；图片必须是图库里的真实图片文件。
// 图库 2026-12-02 起 = 表情包公共层两个根：外壳 data\stickers（生成的 / 导入的）+ dsh-pet assets\memes。
// 这是防止模型/调用方把任意本机文件当附件发出去，不是「媒体免检」。
// 升成模块级是因为代理那一层（createProxy）也要用同一套判据：原来附件一律 block，
// 结果工作台自己发图库图也被拦，界面还报「已确认」。
function mediaAllowed(file, kind) {
  const p = String(file || '').trim();
  if (!p) return '';
  if (kind === 'image' && !IMAGE_RE.test(p)) return '';
  let full = '';
  try { full = fs.realpathSync(p); } catch (e) { return ''; }
  const roots = [];
  if (kind === 'voice') roots.push(path.join(DATA_DIR, 'QQ能力', 'voice'));
  // 图片：表情包公共图库（data\stickers 生成的 + dsh-pet 池），两个根都放行。
  if (kind === 'image') {
    roots.push(stickerSvc.ROOT);
    roots.push(petMemes.memesDir());
  }
  for (const root of roots) {
    let real = '';
    try { real = fs.realpathSync(root); } catch (e) { continue; }
    if (full === real || full.startsWith(real + path.sep)) return full;
  }
  return '';
}

function normalizeText(s) {
  return String(s == null ? '' : s)
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\uFEFF\u2060\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '');
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function luhnOk(digits) {
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (dbl) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0 && digits.length >= 12;
}

function findIpv4(flat) {
  const hits = [];
  // 数字之间被空格拆开的 IP：先给检测串补点，原始 matched 仍回原文里找
  const probe = flat.replace(/(\d)\s+(?=\d)/g, '$1.');
  const re = /\d{1,3}(?:[.。·]\d{1,3}){3}/g;
  let m;
  while ((m = re.exec(probe))) {
    const parts = m[0].split(/[.。·]/).map(Number);
    if (parts.some(function (n) { return n > 255; })) continue;
    hits.push({ code: 'IP-V4', match: m[0] });
  }
  return hits;
}

function findIpv6(flat) {
  const hits = [];
  const re = /[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,}/gi;
  let m;
  while ((m = re.exec(flat))) {
    const s = m[0];
    if (!s.includes(':') || s.split(':').length < 3) continue;
    if (s.includes('::')) { hits.push({ code: 'IP-V6', match: s }); continue; }
    const groups = s.split(':').filter(function (x) { return x !== ''; });
    if (groups.length >= 4 && /[a-f]/i.test(s)) hits.push({ code: 'IP-V6', match: s });
  }
  return hits;
}

function matchAsset(flat, asset, kind) {
  const v = asset.value;
  if (!v) return false;
  if (kind === 'host' || kind === 'user') {
    const re = new RegExp('(?<![a-z0-9])' + escapeRe(v) + '(?![a-z0-9])', 'i');
    return re.test(flat);
  }
  if (/^\d+$/.test(v)) {
    const re = new RegExp('(?<!\\d)' + escapeRe(v) + '(?!\\d)');
    return re.test(flat);
  }
  if (kind === 'secret' || kind === 'path' || kind === 'ip') {
    return flat.toLowerCase().includes(v.toLowerCase());
  }
  const re = new RegExp('(?<![a-z0-9_])' + escapeRe(v) + '(?![a-z0-9_])', 'i');
  return re.test(flat);
}

function pushHit(hits, code, label, match, category) {
  hits.push({ code: code, label: label, match: match, category: category || CATEGORY_OF[code] || 'secret' });
}

const CATEGORY_OF = {
  'IP-V4': 'ip', 'IP-V6': 'ip', 'LOCAL-HOST': 'ip',
  'PATH-WIN': 'path', 'PATH-UNIX': 'path', 'PATH-UNC': 'path', 'FILE-URL': 'path',
  'HOST-NAME': 'host',
  'USER-PATH': 'user',
  'SECRET-KEY': 'secret', 'SECRET-TOKEN': 'secret', 'SESSION-ID': 'secret',
  'PHONE': 'account', 'ID-CARD': 'account', 'EMAIL': 'account', 'BANK-CARD': 'account',
  'WXID': 'account', 'OPEN-ID': 'account', 'QQ-ASSET': 'account', 'ASSET-ACCOUNT': 'account',
  'ASSET-SECRET': 'secret', 'ASSET-PATH': 'path', 'ASSET-IP': 'ip', 'ASSET-HOST': 'host', 'ASSET-USER': 'user',
  'ATTACHMENT': 'attachment', 'UNKNOWN-ACTION': 'attachment'
};

function detectAll(flat, assets, cfg) {
  const hits = [];
  // 3.1 本机资产（动态指纹）
  (assets || []).forEach(function (a) {
    if (!matchAsset(flat, a, a.kind)) return;
    const code = {
      ip: 'ASSET-IP', host: 'ASSET-HOST', user: 'ASSET-USER',
      path: 'ASSET-PATH', secret: 'ASSET-SECRET', account: 'ASSET-ACCOUNT'
    }[a.kind] || 'ASSET-ACCOUNT';
    pushHit(hits, code, a.label || a.kind, a.value);
  });
  // 3.2 IP / 本机地址
  findIpv4(flat).forEach(function (h) { pushHit(hits, h.code, 'IPv4 地址', h.match); });
  findIpv6(flat).forEach(function (h) { pushHit(hits, h.code, 'IPv6 地址', h.match); });
  if (/(?<![a-z0-9])localhost(?![a-z0-9])/i.test(flat)) pushHit(hits, 'LOCAL-HOST', 'localhost', 'localhost');

  // 3.3 路径
  const pathRes = [
    // 单字母 + 冒号 + 斜杠才是盘符；前面必须不是字母数字，避免把 https:// 当成 s 盘
    /(?<![A-Za-z0-9])[A-Za-z]:[\\/][^\s，。！？；、"'<>|）(]{2,}/g,
    /\\\\[^\s，。！？；、"'<>|]{2,}/g,
    /(?<![A-Za-z0-9])\/(?:Users|home|root|var|etc|opt)\/[^\s，。！？；、"'<>|）(]*/g,
    /file:\/\/[^\s"'<>]+/gi
  ];
  pathRes.forEach(function (re) {
    let m;
    while ((m = re.exec(flat))) pushHit(hits, re.source.indexOf('file:') >= 0 ? 'FILE-URL' : (m[0].startsWith('\\\\') ? 'PATH-UNC' : (m[0].slice(0, 1) === '/' ? 'PATH-UNIX' : 'PATH-WIN')), '本机路径', m[0]);
  });
  // 用户名只在「路径语境」里算（单独出现可能是正常词）
  assets.forEach(function (a) {
    if (a.kind !== 'user') return;
    const re = new RegExp('(?:Users|用户)[\\\\/ ]+' + escapeRe(a.value), 'i');
    if (re.test(flat)) pushHit(hits, 'USER-PATH', '路径里的用户名', 'Users\\' + a.value);
  });

  // 3.4 密钥 / 令牌
  const secretRes = [
    /\bsk-[A-Za-z0-9_-]{16,}/g,
    /\bark-[A-Za-z0-9_-]{16,}/g,
    /\b(?:ghp_|gho_|ghs_|xox[baprs]-)[A-Za-z0-9_-]{10,}/g,
    /\bAKIA[0-9A-Z]{16}\b/g,
    /\bBearer\s+[A-Za-z0-9._~+\/=-]{12,}/gi,
    /\b(?:token|password|passwd|secret|api[-_]?key|access[-_]?key)\s*[=:：]\s*[^\s，。；]{6,}/gi,
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g
  ];
  secretRes.forEach(function (re) {
    let m;
    while ((m = re.exec(flat))) pushHit(hits, 'SECRET-KEY', '疑似密钥', m[0]);
  });
  const sid = flat.match(/\bsession-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i);
  if (sid) pushHit(hits, 'SESSION-ID', 'DSH 会话 id', sid[0]);

  // 3.5 账号 / 联系方式
  const phoneRe = /(?<!\d)(?:\+?86[\s-]?)?1[3-9]\d{9}(?!\d)/g;
  let m;
  while ((m = phoneRe.exec(flat))) pushHit(hits, 'PHONE', '手机号', m[0]);
  const phoneSep = /(?<!\d)1[3-9]\d[\s-]\d{4}[\s-]\d{4}(?!\d)/g;
  while ((m = phoneSep.exec(flat))) pushHit(hits, 'PHONE', '手机号', m[0]);
  const idRe = /(?<!\d)\d{6}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g;
  while ((m = idRe.exec(flat))) pushHit(hits, 'ID-CARD', '身份证号', m[0]);
  const mail = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
  while ((m = mail.exec(flat))) pushHit(hits, 'EMAIL', '邮箱', m[0]);
  // 只认「四位一组用空格/横线分开」的卡号：连续 16~19 位会和 18 位身份证重叠，
  // 重叠命中会让打码互相打架（先打码的命中把后一个的原文替换掉 ⇒ 判成打码失败）。
  const bankRe = /(?<!\d)\d{4}[\s-]\d{4}[\s-]\d{4}[\s-]\d{4}(?:[\s-]\d{1,3})?(?!\d)/g;
  while ((m = bankRe.exec(flat))) {
    const digits = m[0].replace(/[\s-]/g, '');
    if (digits.length >= 16 && digits.length <= 19 && luhnOk(digits)) pushHit(hits, 'BANK-CARD', '银行卡号', m[0]);
  }
  const wxid = flat.match(/\bwxid_[A-Za-z0-9_-]{6,}/i);
  if (wxid) pushHit(hits, 'WXID', '微信号', wxid[0]);
  const openid = flat.match(/\b(?:ou|on)_[0-9a-f]{20,}/i);
  if (openid) pushHit(hits, 'OPEN-ID', 'open_id', openid[0]);
  return hits;
}

function maskFor(hit) {
  const m = String(hit.match || '');
  if (hit.code === 'PHONE') {
    const d = m.replace(/[^\d]/g, '');
    if (d.length >= 7) return d.slice(0, 3) + '****' + d.slice(-4);
    return '[已隐藏号码]';
  }
  if (hit.code === 'ID-CARD') {
    return m.length >= 8 ? m.slice(0, 4) + '**********' + m.slice(-4) : '[已隐藏证件]';
  }
  if (hit.code === 'EMAIL') {
    const at = m.indexOf('@');
    return at > 0 ? m.slice(0, 1) + '***' + m.slice(at) : '[已隐藏邮箱]';
  }
  if (hit.code === 'BANK-CARD') {
    const d = m.replace(/[^\d]/g, '');
    return d.length >= 4 ? '**** **** **** ' + d.slice(-4) : '[已隐藏卡号]';
  }
  if (hit.code === 'IP-V4' || hit.code === 'IP-V6' || hit.code === 'ASSET-IP') return '[已隐藏地址]';
  if (hit.code === 'PATH-WIN' || hit.code === 'PATH-UNIX' || hit.code === 'PATH-UNC' || hit.code === 'FILE-URL' || hit.code === 'ASSET-PATH') return '[已隐藏路径]';
  return '[已隐藏]';
}

function actionOf(hit, cfg) {
  const cat = hit.category || CATEGORY_OF[hit.code] || 'secret';
  return (cfg.action && cfg.action[cat]) || 'block';
}

// 判定入口：纯函数，不写盘。ctx = { channel, chatType, chatId }
function checkText(text, ctx, opts) {
  const cfg = normalizeConfig((opts && opts.config) || DEFAULT_CONFIG);
  const channel = String((ctx && ctx.channel) || '').toLowerCase();
  if (!cfg.enabled) return { verdict: 'pass', text: String(text || ''), hits: [], rules: [], disabled: true };
  if (channel && hasOwn(cfg.channels, channel) && cfg.channels[channel] !== true) {
    return { verdict: 'pass', text: String(text || ''), hits: [], rules: [], disabled: true };
  }
  let flat = normalizeText(text);
  // 2026-12-02（审查包 P0-1）：附件必须在这里单独判，不能指望文本规则。
  //   原来 handle() 是 `check('', { attachment })` —— text 空串 ⇒ detectAll 没有输入 ⇒ 必然 pass，
  //   默认配置里写着的 `action.attachment: 'block'` 从来没生效过：发图 / 发文件 / 合并转发直接放行。
  //   二进制打不了码，所以 redact 一律按 block 走；真要放行得显式把 action.attachment 配成 'pass'。
  if (ctx && ctx.attachment) {
    const actAtt = (cfg.action && cfg.action.attachment) || 'block';
    if (actAtt !== 'pass') {
      const hitsAtt = [{ code: 'ATTACHMENT', match: String(ctx.attachment) }];
      if (cfg.mode === 'shadow') {
        return { verdict: 'pass', text: String(text || ''), hits: hitsAtt, rules: ['ATTACHMENT'], shadow: true, would: 'block' };
      }
      return { verdict: 'block', text: String(text || ''), hits: hitsAtt, rules: ['ATTACHMENT'] };
    }
  }
  // 明确放行的短语：先摘掉再判，避免「用户自己写的白名单」被自己的规则拦
  cfg.allowPhrases.forEach(function (p) {
    flat = flat.replace(new RegExp(escapeRe(p), 'gi'), '〔放行〕');
  });
  const assets = (opts && opts.assets) || [];
  const hits = detectAll(flat, assets, cfg);
  if (!hits.length) return { verdict: 'pass', text: String(text || ''), hits: [], rules: [] };

  // 归并同一段重复命中
  const seen = new Set();
  const uniq = [];
  hits.forEach(function (h) {
    const k = h.code + '|' + h.match;
    if (seen.has(k)) return;
    seen.add(k);
    uniq.push(h);
  });

  const actions = uniq.map(function (h) { return actionOf(h, cfg); });
  const worst = actions.indexOf('block') >= 0 ? 'block' : (actions.indexOf('redact') >= 0 ? 'redact' : 'pass');
  const rules = uniq.map(function (h) { return h.code; });
  if (cfg.mode === 'shadow') {
    return { verdict: 'pass', text: String(text || ''), hits: uniq, rules: rules, shadow: worst !== 'pass', would: worst };
  }
  if (worst === 'block') {
    return { verdict: 'block', text: String(text || ''), hits: uniq, rules: rules };
  }
  if (worst === 'redact') {
    let out = String(text || '');
    for (let i = 0; i < uniq.length; i++) {
      const h = uniq[i];
      if (actionOf(h, cfg) !== 'redact') continue;
      if (out.indexOf(h.match) < 0) {
        // 打码打不准（比如全角原文）⇒ 退回整条拒绝，绝不放过
        return { verdict: 'block', text: String(text || ''), hits: uniq, rules: rules.concat(['REDACT-FAILED']) };
      }
      out = out.split(h.match).join(maskFor(h));
    }
    return { verdict: 'redact', text: out, hits: uniq, rules: rules };
  }
  return { verdict: 'pass', text: String(text || ''), hits: uniq, rules: rules };
}

function hasOwn(o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); }

  return { checkText, maskFor, mediaAllowed }
}

module.exports = { createPolicy }
