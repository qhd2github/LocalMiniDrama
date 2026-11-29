'use strict';

/**
 * 图片生成耗时预估（基于本机历史实测）
 *
 * 为什么不写死公式：图片模型单步成本差异很大（juggernaut-xl 30 步 ≈ 18s，
 * T01-Krea2 8 步 ≈ 33s，flux2-klein 4 步 ≈ 8s），固定系数会误差 10 倍以上。
 * 因此这里直接读 `image_generations` 的实测 created_at→completed_at：
 * - 中位数抗冷启动（首次加载模型 100s+）与偶发抖动；
 * - 采样像素 ∝ 耗时，同模型内按像素比线性缩放；
 * - 只取最近若干条，模型换了权重/步数也能慢慢跟上。
 */

const MAX_SAMPLES = 60;
/** 面积相差 15% 以内视为「同尺寸」，直接用中位数 */
const EXACT_AREA_TOLERANCE = 0.15;

function parseSize(size) {
  const m = String(size || '').trim().match(/^(\d+)\s*[x*×]\s*(\d+)$/i);
  if (!m) return null;
  const w = parseInt(m[1], 10);
  const h = parseInt(m[2], 10);
  if (!w || !h) return null;
  return { w, h, mp: (w * h) / 1e6 };
}

function median(nums) {
  const arr = nums.filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  if (!arr.length) return 0;
  const mid = Math.floor(arr.length / 2);
  return arr.length % 2 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2;
}

/** 历史记录 → [{ size, mp, seconds }]，按耗时排序前剔除异常（>10 分钟视为中断残留） */
function toSamples(rows) {
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const parsed = parseSize(r && r.size);
    if (!parsed) continue;
    const start = r.created_at ? new Date(r.created_at).getTime() : NaN;
    const end = r.completed_at ? new Date(r.completed_at).getTime() : NaN;
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    const seconds = (end - start) / 1000;
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 600) continue;
    out.push({ size: r.size, mp: parsed.mp, seconds });
  }
  return out;
}

/**
 * @param {Array<{size:string,created_at:string,completed_at:string}>} rows 历史记录
 * @param {string} targetSize 目标尺寸，如 '1280x720'
 * @returns {{seconds:number, samples:number, basis:string, from_size?:string}}
 *   basis: exact（同尺寸）/ scaled（按像素比缩放近似）/ none（无数据）
 */
function estimateImageSeconds(rows, targetSize) {
  const target = parseSize(targetSize);
  const samples = toSamples(rows);
  if (!target || !samples.length) return { seconds: 0, samples: 0, basis: 'none' };

  const exact = samples.filter((s) => Math.abs(s.mp / target.mp - 1) <= EXACT_AREA_TOLERANCE);
  if (exact.length) {
    return { seconds: Math.round(median(exact.map((s) => s.seconds))), samples: exact.length, basis: 'exact', from_size: exact[0].size };
  }

  // 无同尺寸样本：取面积最接近的一组，按像素比线性缩放
  let best = null;
  for (const s of samples) {
    const dist = Math.abs(Math.log(s.mp / target.mp));
    if (!best || dist < best.dist) best = { dist, mp: s.mp };
  }
  if (!best) return { seconds: 0, samples: 0, basis: 'none' };
  const group = samples.filter((s) => Math.abs(Math.log(s.mp / best.mp)) < 0.05);
  const baseSeconds = median(group.map((s) => s.seconds));
  if (!baseSeconds) return { seconds: 0, samples: 0, basis: 'none' };
  return {
    seconds: Math.round(baseSeconds * (target.mp / best.mp)),
    samples: group.length,
    basis: 'scaled',
    from_size: group[0].size,
  };
}

module.exports = { parseSize, median, toSamples, estimateImageSeconds, MAX_SAMPLES, EXACT_AREA_TOLERANCE };
