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
  /[，、,]?\s*(无|没有|不要|不含|禁止)[^，。；,;]{0,20}/g,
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
  for (const re of NEGATIVE_FRAGMENTS) t = t.replace(re, '');
  // 清理残留在句首尾与重复的标点
  t = t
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

module.exports = {
  PROP_NEGATIVE_PROMPT,
  sanitizePropPrompt,
  hasStyleTokens,
  mergePropNegative,
  STYLE_TOKENS,
};
