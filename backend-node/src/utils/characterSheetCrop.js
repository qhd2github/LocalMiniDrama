'use strict';

/**
 * 角色设定图（四格/多格）裁切
 *
 * 背景：设定图存进 characters.image_url 会被分镜/视频当参考图用 →
 * 模型会复刻分格布局（实测：造型图直接抄了左侧大头特写，出半身照）。
 * 正确做法：主图 = 裁出的「正面全身格」；整张设定图另存 four_view_image_url（资料用）。
 * 版式：三视图（正面 | 90° 侧面 | 背面），旧图可能是四格（脸特写 | 正面 | 背面 | 侧脸）。
 */

const path = require('path');
const fs = require('fs');

/** 该图是否像多格设定图（宽扁画幅 16:9 左右） */
async function looksLikeSheet(absPath) {
  try {
    const sharp = require('sharp');
    const meta = await sharp(absPath).metadata();
    const w = meta.width || 0;
    const h = meta.height || 0;
    if (!w || !h) return false;
    return w / h >= 1.45;
  } catch (_) {
    return false;
  }
}

/**
 * 检测设定图的竖向分割线，返回各面板的 [left, width]。
 * 设定图是三格：正面全身 | 90° 侧面全身 | 背面全身，中间有浅色分割线；
 * 用「逐列与右邻列差值的行中位数」找峰值即可稳定定位（实测都在 0.33/0.67 附近）。
 */
async function detectPanels(absPath) {
  try {
    const sharp = require('sharp');
    const buf = fs.readFileSync(absPath);
    const meta = await sharp(buf).metadata();
    const W = meta.width || 0;
    const H = meta.height || 0;
    if (!W || !H) return [];
    const { data, info } = await sharp(buf).greyscale().raw().toBuffer({ resolveWithObject: true });
    const colDiff = new Array(info.width).fill(0);
    for (let x = 0; x < info.width - 1; x += 1) {
      const vals = [];
      for (let y = 0; y < info.height; y += 7) {
        vals.push(Math.abs(data[y * info.width + x] - data[y * info.width + x + 1]));
      }
      vals.sort((a, b) => a - b);
      colDiff[x] = vals[Math.floor(vals.length / 2)];
    }
    const avg = colDiff.reduce((a, b) => a + b, 0) / colDiff.length;
    const peaks = [];
    for (let x = 1; x < colDiff.length - 1; x += 1) {
      if (colDiff[x] > Math.max(6, avg * 2.2) && colDiff[x] >= colDiff[x - 1] && colDiff[x] >= colDiff[x + 1]) peaks.push(x);
    }
    const merged = [];
    for (const p of peaks) {
      if (merged.length && p - merged[merged.length - 1] < info.width * 0.02) continue;
      merged.push(p);
    }
    if (merged.length < 2) return [];
    const bounds = [0, ...merged, info.width];
    const panels = [];
    for (let i = 0; i < bounds.length - 1; i += 1) {
      const left = bounds[i];
      const width = bounds[i + 1] - left;
      if (width < info.width * 0.08) continue; // 太窄的不是面板
      panels.push({ left, width });
    }
    return panels;
  } catch (_) {
    return [];
  }
}

/**
 * 从设定图裁出「正面全身」那一格。
 * 版式：三视图（正面 | 侧面 | 背面）→ 第 1 格；旧四格（脸特写 | 正面 | 背面 | 侧脸）→ 第 2 格。
 * 优先用分割线检测，检测失败才退回固定比例。
 * @returns {Promise<string|null>} 新文件的绝对路径；不是设定图或失败返回 null
 */
async function cropFrontPanel(absPath, { ratioStart = 0, ratioWidth = 1 / 3 } = {}) {
  if (!absPath || !fs.existsSync(absPath)) return null;
  if (!(await looksLikeSheet(absPath))) return null;
  try {
    const sharp = require('sharp');
    const buf = fs.readFileSync(absPath); // Windows：避免 libvips 直接 open 中文路径
    const meta = await sharp(buf).metadata();
    const w = meta.width;
    const h = meta.height;

    const panels = await detectPanels(absPath);
    let box;
    if (panels.length >= 2) {
      // 旧四格版：panel0=脸特写，panel1=正面全身；三视图版：panel0=正面全身
      const p = panels.length >= 4 ? panels[1] : panels[0];
      box = { left: p.left, width: p.width };
    } else {
      box = { left: Math.round(w * ratioStart), width: Math.round(w * ratioWidth) };
    }
    box.left = Math.max(0, Math.min(box.left, w - 2));
    box.width = Math.max(2, Math.min(box.width, w - box.left));

    const dir = path.dirname(absPath);
    const ext = path.extname(absPath) || '.png';
    const base = path.basename(absPath, ext);
    const outAbs = path.join(dir, `${base}_frontpanel${ext}`);
    await sharp(buf).extract({ left: box.left, top: 0, width: box.width, height: h }).toFile(outAbs);
    return outAbs;
  } catch (_) {
    return null;
  }
}

/** 绝对路径 → 存储相对路径（统一正斜杠） */
function toStorageRel(storagePath, absPath) {
  return path.relative(storagePath, absPath).split(path.sep).join('/');
}

module.exports = { looksLikeSheet, detectPanels, cropFrontPanel, toStorageRel };
