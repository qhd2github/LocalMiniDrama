'use strict';

/**
 * 清理只适合「角色设定图 / 三视图 / 道具图」的风格词。
 *
 * 项目自定义画风经常顺手写上「全身像，纯色背景」这类设定图指令；
 * 但它会被注入视频提示词，H3 等模型会照做，导致成片里场景消失、人物站到白底上。
 * 视频里不需要这类背景/版式指令，统一剔除。
 */
const VIDEO_STYLE_DROP_CLAUSES = [
  /全身像|全身照|三视图|三面图|立绘|角色设定图|设定图/,
  /纯色背景|纯白背景|白色背景|白底|纯色底|简单背景|干净背景/,
  /\bfull[\s-]*body(?:\s+(?:shot|shots|view))?\b/i,
  /\bsolid[\s-]*colou?r\s+background\b/i,
  /\b(?:plain|pure|clean(?:\s+simple)?)\s+white\s+background\b/i,
  /\bwhite\s+background\b/i,
  /\bcharacter\s+(?:sheet|turnaround|reference\s+sheet)\b/i,
];

/**
 * @param {string} text 风格描述（中文或英文，逗号/分号分隔的短句）
 * @returns {string} 去掉设定图/纯色背景类短句后的风格描述
 */
function sanitizeVideoStyleText(text) {
  const raw = String(text || '').trim();
  if (!raw) return '';
  const hasCjk = /[\u3400-\u9fff]/.test(raw);
  const sep = hasCjk ? '，' : ', ';
  const parts = raw
    .split(/[，,；;。\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const kept = parts
    .filter((part) => !VIDEO_STYLE_DROP_CLAUSES.some((re) => re.test(part)))
    .map((part) => part.replace(/^(?:and|with|和|以及)\s+/i, '').trim())
    .filter(Boolean);
  return kept.join(sep);
}

module.exports = { sanitizeVideoStyleText, VIDEO_STYLE_DROP_CLAUSES };
