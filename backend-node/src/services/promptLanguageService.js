'use strict';

/**
 * 有些工作流（SDXL / Juggernaut 等）的 CLIP 文本编码器几乎读不懂中文：
 * 中文场景/道具描述会被当成噪声，结果退化成通用人像。给这类模型呼出图片 API 前，
 * 用当前文本模型把含中文的图片提示词翻成英文。其他中文友好模型（Flux/Qwen/Z-Image/Krea/H3 等）不动。
 *
 * 翻译失败时保留原文（宁可画错也不让整个任务失败），但会记录 warning。
 */
const aiClient = require('./aiClient');

const SDXL_LIKE_MODEL = /(juggernaut|realvis|sdxl|pony|dreamshaper|epicrealism|majicmix|chilloutmix|jibmix|animagine)/i;
const CHINESE_CAPABLE_MODEL = /(flux|qwen|zimage|z-image|krea|h3|moss|anima|chatglm|doubao|seedream|nano-banana|gpt|dall)/i;

function hasChinese(text) {
  return /[\u4e00-\u9fff]/.test(String(text || ''));
}

function needsEnglishForModel(modelName) {
  const effective = String(modelName || '').trim();
  return SDXL_LIKE_MODEL.test(effective) || (!CHINESE_CAPABLE_MODEL.test(effective) && !effective);
}

/**
 * @param {object} db
 * @param {object} log
 * @param {string} modelName 图片工作流/模型名
 * @param {string} imagePrompt 待调用图片 API 的完整提示词
 * @returns {Promise<string>} 英文提示词（已满足条件时原样返回）
 */
async function ensurePromptLanguageForModel(db, log, modelName, imagePrompt) {
  const p = String(imagePrompt || '');
  if (!hasChinese(p) || !needsEnglishForModel(modelName)) return p;

  try {
    const translated = await aiClient.generateText(
      db,
      log,
      'text',
      'Translate the following image generation prompt into natural English. Keep style words, aspect ratios, layout instructions, and every "No people" / empty-scene constraint intact; do not add or remove content. Output ONLY the translated prompt, no explanation:\n\n' + p,
      '',
      { temperature: 0.1, max_tokens: 4096 }
    );
    const out = String(translated || '').trim();
    // 翻译偶尔会残留少量中文（例如尾部标签），SDXL CLIP 只忽略那几个 token，
    // 不能因此把整段已经英文化的主体描述退回中文。以中文字符占比判断可用性。
    const residualChinese = (out.match(/[\u4e00-\u9fff]/g) || []).length;
    if (out && (residualChinese === 0 || residualChinese / out.length <= 0.02)) {
      log.info('[图片提示词] 已为英文编码器模型翻译为英文', {
        model: String(modelName || ''),
        original_len: p.length,
        translated_len: out.length,
      });
      return out;
    }
    log.warn('[图片提示词] 英文翻译结果异常，继续用原文', { model: String(modelName || '') });
    return p;
  } catch (err) {
    log.warn('[图片提示词] 英文翻译失败，继续用原文', { model: String(modelName || ''), error: err.message });
    return p;
  }
}

module.exports = {
  SDXL_LIKE_MODEL,
  CHINESE_CAPABLE_MODEL,
  hasChinese,
  needsEnglishForModel,
  ensurePromptLanguageForModel,
};
