'use strict';

/**
 * 道具提示词清洗/负面词（纯函数，便于单测）
 *
 * 背景（2026-11-29 审查）：
 * 1. 旧的润色提示词强制把 `no extra objects, no people, no hands, no environment`
 *    写进**正向** prompt —— 扩散模型不执行否定，反而会把 people/hands/objects 当正向词，
 *    变成"多出来的手/人物/杂物"。道具图必须正向描述 + 独立负面词。
 * 2. 道具是水印/乱码文字/商标最高发的品类，但 props 的 negative_prompt 全为空，
 *    且 0 参考图时 imageClient 不注入任何负面片段 → 完全没有约束。
 * 3. 生成侧还会再追加一次画风，与 prompt 末尾已有画风重复。
 */

/** 道具默认负面词：乱码文字/水印/人物手部/桌面环境/多物体/夸张光影 */
const PROP_NEGATIVE_PROMPT = [
  'text', 'watermark', 'logo', 'signature', 'label', 'lettering', 'garbled text',
  'people', 'person', 'human', 'hands', 'fingers', 'arms', 'body parts',
  'table surface', 'desk', 'floor', 'wall', 'background scenery', 'environment', 'room', 'props around',
  'multiple objects', 'second object', 'clutter', 'reflection', 'cast shadow', 'gradient background',
  'dramatic lighting', 'rim light', 'lens flare', 'bokeh', 'depth of field', 'blurry', 'lowres', 'jpeg artifacts',
].join(', ');

/** 需要从正向 prompt 里剔除的否定片段（中文/英文） */
const NEGATIVE_FRAGMENTS = [
  /\bwith\s+no\s+[a-z][a-z\s-]{0,40}/gi,
  /\bwithout\s+[a-z][a-z\s-]{0,40}/gi,
  /\bno\s+(extra\s+)?(objects?|people|persons?|humans?|hands?|fingers?|environment|background|shadows?|text|watermarks?|logos?)\b/gi,
  /\bnot\s+(a\s+)?(scene|people|hands?|person)\b/gi,
  // 中文否定句：吞到句末（，。；）为止，整串「无人物、手、家具、环境」一次删干净，
  // 不再只删 20 字导致残留“散落杂物及其他道具”这类碎片
  /[，、,]?\s*(无|没有|不要|不含|禁止)[^。；;，,]*/g,
];

/**
 * 正向里合法的「无」词（无缝背景 / 无影棚 / 无痕…）：不保护它们，
 * “无”→否定句的正则会连「无缝纯色摄拍背景」一起删掉，道具图就直接没有纯色底要求了。
 */
const LEGIT_WU_WORDS = ['无缝', '无影棚', '无痕', '无重影'];

/** 与「道具资产主图」冲突的构图词（旧提示词里常见） */
const CONFLICT_FRAGMENTS = [
  /[，、,]?\s*电影化构图[^，。；,;]*/g,
  /[，、,]?\s*\bcine(?:matic)?\s+framing\b/gi,
];

/** 画风关键词（用于判断 prompt 是否已经带了画风，避免重复追加） */
const STYLE_TOKENS = [
  'photorealistic', 'hyperrealistic', 'realistic', 'photography', 'cinematic', 'sharp focus',
  'natural lighting', 'raw photo', 'film grain', 'illustration', 'anime', 'render',
];

/**
 * 清洗道具正向提示词：删掉否定句（保留 single object only / seamless backdrop 这类正向短语）
 * @param {string} prompt
 * @returns {string}
 */
function sanitizePropPrompt(prompt) {
  let t = String(prompt || '');
  if (!t.trim()) return '';
  // 先把合法的「无」词换成占位符，避开中文否定句正则
  const protectedWords = [];
  for (const word of LEGIT_WU_WORDS) {
    if (!t.includes(word)) continue;
    const token = `\u0000PROTECT${protectedWords.length}\u0000`;
    protectedWords.push(word);
    t = t.split(word).join(token);
  }
  for (const re of NEGATIVE_FRAGMENTS) t = t.replace(re, '');
  for (const re of CONFLICT_FRAGMENTS) t = t.replace(re, '');
  protectedWords.forEach((word, i) => {
    t = t.split(`\u0000PROTECT${i}\u0000`).join(word);
  });
  // 清理残留在句首尾与重复的标点
  t = t
    .replace(/[。；;]\s*$/g, '')
    .replace(/[,;，；]\s*(?=[,;，；])/g, '')
    .replace(/^\s*[,;，；]\s*/g, '')
    .replace(/\s*[,;，；]\s*$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return t;
}

/** 正向 prompt 是否已经带了画风词（避免生成侧再追加一次画风） */
function hasStyleTokens(prompt) {
  const t = String(prompt || '').toLowerCase();
  if (!t) return false;
  let hits = 0;
  for (const token of STYLE_TOKENS) if (t.includes(token)) hits += 1;
  return hits >= 2;
}

/**
 * 合并用户负面词与道具默认负面词（已包含的项不重复追加）
 * @param {string} userNegative 用户自定义负面词
 * @param {string} [extraDefaults] 额外默认负面词（如四视图专用）
 * @param {string[]} [drop] 需要剔除的默认项（四视图要保留多份同款物体 → 去掉 multiple objects / second object）
 */
function mergePropNegative(userNegative, extraDefaults = '', drop = []) {
  const user = String(userNegative || '').trim();
  const dropSet = new Set((Array.isArray(drop) ? drop : []).map((x) => String(x).toLowerCase()));
  const defaults = (PROP_NEGATIVE_PROMPT + (extraDefaults ? ', ' + String(extraDefaults).trim() : ''))
    .split(',')
    .map((x) => x.trim())
    .filter((x) => x && !dropSet.has(x.toLowerCase()))
    .join(', ');
  if (!user) return defaults;
  const lower = user.toLowerCase();
  const extra = defaults
    .split(',')
    .map((x) => x.trim())
    .filter((x) => x && !lower.includes(x.toLowerCase()));
  return extra.length ? `${user}, ${extra.join(', ')}` : user;
}

/** 可与人比较的尺寸词（道具图上看不出绝对尺寸，只能用类比） */
const SCALE_WORDS = [
  [/掌心|巴掌|手掌大|单手可握|palm[- ]?sized/i, 'palm-sized'],
  [/拇指大|指尖大|thumb[- ]?sized/i, 'thumb-sized'],
  [/拳头|握拳大|fist[- ]?sized/i, 'about fist-sized'],
  [/一臂|齐臂|臂长|arm'?s length/i, 'about one arm long'],
  [/齐膝|膝高|knee[- ]high/i, 'about knee-high'],
  [/半人高|齐腰|腰高|waist[- ]high/i, 'about waist-high'],
  [/一人高|人高|human[- ]height/i, 'about human height'],
];
const CMC_PER_UNIT = { '寸': 3.3, '尺': 33.3, '厘米': 1, 'cm': 1 };
const CN_DIGITS = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

function cnToNumber(raw) {
  const s = String(raw || '').trim();
  if (/^[0-9]+$/.test(s)) return Number(s);
  const tenMatch = s.match(/^([一二两三四五六七八九])?十([一二两三四五六七八九])?$/);
  if (tenMatch) return (tenMatch[1] ? CN_DIGITS[tenMatch[1]] : 1) * 10 + (tenMatch[2] ? CN_DIGITS[tenMatch[2]] : 0);
  return CN_DIGITS[s] || null;
}

/**
 * 从道具描述/提示词里抽出「可比较的真实尺寸」，给分镜生图的参考图标签用。
 * 原因：单独的道具图看不出绝对尺寸，模型容易把“寸”类古物画成巨型器械。
 * @param {string} text
 * @returns {string} 英文尺寸短语；没写成具体尺寸时返回 ''
 */
function extractPropScale(text) {
  const t = String(text || '');
  if (!t) return '';
  const m = t.match(/([0-9]+|[一二两三四五六七八九十]+)\s*(寸|尺|厘米|cm)/i);
  if (m) {
    const n = cnToNumber(m[1]);
    const per = CMC_PER_UNIT[m[2].toLowerCase()] ?? CMC_PER_UNIT[m[2]];
    if (n && per) {
      const cm = n * per;
      const rounded = cm < 50 ? Math.round(cm) : Math.round(cm / 5) * 5;
      return `about ${rounded} cm`;
    }
  }
  for (const [re, phrase] of SCALE_WORDS) if (re.test(t)) return phrase;
  return '';
}

module.exports = {
  PROP_NEGATIVE_PROMPT,
  sanitizePropPrompt,
  hasStyleTokens,
  mergePropNegative,
  extractPropScale,
  STYLE_TOKENS,
};
