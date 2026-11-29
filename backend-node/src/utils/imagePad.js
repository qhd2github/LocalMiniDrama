'use strict';

/**
 * 把参考图「补边」成目标画幅（不裁切）。
 *
 * 背景：D19（Flux2-Klein 换装）工作流里空 latent 的宽高取自参考图
 * （GetImageSize ← 1MP 缩放后的参考图），所以**输出画幅 ≈ 参考图画幅**。
 * 之前参考图是窄条（261×864 的正面格）→ 输出越来越窄（576×1808），
 * 甚至一次比一次更窄（每轮拿上一轮窄图当参考）。
 * 这里把参考图补边到 3:4，输出就稳定是 3:4，且人物一点没被裁。
 */

const path = require('path');
const fs = require('fs');

/** 与目标画幅差异超过该比例才补边 */
const TOLERANCE = 0.06;

/**
 * @param {string} storageLocalPath 存储根目录
 * @param {string} imageRel 参考图相对路径
 * @param {number} aspectW 目标宽比（如 3）
 * @param {number} aspectH 目标高比（如 4）
 * @returns {Promise<string>} 补边后的相对路径（无需补边时返回原路径）
 */
async function padImageToAspect(storageLocalPath, imageRel, aspectW = 3, aspectH = 4) {
  const rel = String(imageRel || '').replace(/^https?:\/\/[^/]+\//, '').split('/static/').pop().replace(/^\/+/, '');
  if (!rel) return imageRel;
  const abs = path.join(storageLocalPath, rel);
  if (!fs.existsSync(abs)) return imageRel;
  try {
    const sharp = require('sharp');
    const buf = fs.readFileSync(abs);
    const meta = await sharp(buf).metadata();
    const w = meta.width || 0;
    const h = meta.height || 0;
    if (!w || !h) return imageRel;
    const target = aspectW / aspectH;
    const current = w / h;
    if (Math.abs(current - target) <= TOLERANCE) return imageRel;

    // 用主色（通常是纯色背景）补边，避免出现突兀边框
    let bg = { r: 240, g: 240, b: 240 };
    try {
      const stats = await sharp(buf).stats();
      const d = stats.dominant || {};
      if (typeof d.r === 'number') bg = { r: d.r, g: d.g, b: d.b };
    } catch (_) {}

    let outW = w;
    let outH = h;
    if (current < target) outW = Math.round(h * target);
    else outH = Math.round(w / target);

    const outRel = rel.replace(/(\.[a-z]+)$/i, `_pad${aspectW}x${aspectH}$1`);
    const outAbs = path.join(storageLocalPath, outRel);
    await sharp(buf)
      .resize({ width: outW, height: outH, fit: 'contain', background: { ...bg, alpha: 1 } })
      .toFile(outAbs);
    return outRel;
  } catch (_) {
    return imageRel;
  }
}

module.exports = { padImageToAspect };
