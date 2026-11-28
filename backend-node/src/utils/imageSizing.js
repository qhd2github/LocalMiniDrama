'use strict';

/**
 * 图片「分辨率档位」→ 具体像素尺寸。
 * 约定：档位 = 短边像素（如 1024 / 1280 / 1536），按画幅等比换算并向下对齐到偶数。
 * 用于角色 / 场景 / 道具 / 分镜图的按请求覆盖尺寸（ComfyUI 与云端协议通用）。
 */

function parseAspect(aspectRatio) {
  const m = String(aspectRatio || '').trim().match(/^(\d+)\s*[:：]\s*(\d+)$/);
  if (!m) return null;
  const a = parseInt(m[1], 10);
  const b = parseInt(m[2], 10);
  if (!a || !b) return null;
  return { a, b };
}

/**
 * @param {string} aspectRatio 形如 '16:9'
 * @param {number|string} shortSide 短边像素
 * @returns {string|null} 形如 '1280x720'
 */
function sizeFromShortSide(aspectRatio, shortSide) {
  const ratio = parseAspect(aspectRatio);
  const short = Math.round(Number(shortSide));
  if (!ratio || !Number.isFinite(short) || short < 64 || short > 4096) return null;
  const even = (v) => Math.max(2, Math.round(v / 2) * 2);
  const { a, b } = ratio;
  if (a >= b) return `${even((short * a) / b)}x${short}`;
  return `${short}x${even((short * b) / a)}`;
}

/**
 * 按「长边像素」换算尺寸（前端图片分辨率档位用这个语义：1024/1280/1536 = 长边）。
 * @returns {string|null} 形如 '1536x864'
 */
function sizeFromLongSide(aspectRatio, longSide) {
  const ratio = parseAspect(aspectRatio);
  const long = Math.round(Number(longSide));
  if (!ratio || !Number.isFinite(long) || long < 64 || long > 4096) return null;
  const even = (v) => Math.max(2, Math.round(v / 2) * 2);
  const { a, b } = ratio;
  if (a >= b) return `${long}x${even((long * b) / a)}`;
  return `${even((long * a) / b)}x${long}`;
}

module.exports = { sizeFromShortSide, sizeFromLongSide, parseAspect };
