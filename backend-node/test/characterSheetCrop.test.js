const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');

const cropUtil = require('../src/utils/characterSheetCrop');

const PANEL_W = 500;
const PANEL_H = 500;

/** 造一张多格设定图：每格一个纯色，中间一条竖分割线 */
async function makeSheet(colors) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sheet-'));
  const w = PANEL_W * colors.length;
  const cells = colors
    .map((c, i) => `<rect x="${i * PANEL_W + 2}" y="0" width="${PANEL_W - 4}" height="${PANEL_H}" fill="${c}"/>`)
    .join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${PANEL_H}">
<rect width="${w}" height="${PANEL_H}" fill="#ffffff"/>${cells}</svg>`;
  const file = path.join(dir, 'sheet.png');
  await sharp(Buffer.from(svg)).png().toFile(file);
  return file;
}

/** 取图片中心点的 RGB */
async function centerPixel(file) {
  const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
  const x = Math.floor(info.width / 2);
  const y = Math.floor(info.height / 2);
  const idx = (y * info.width + x) * info.channels;
  return [data[idx], data[idx + 1], data[idx + 2]];
}

describe('角色设定图裁切（三视图版式）', () => {
  it('三视图（正面 | 侧面 | 背面）取第 1 格正面全身', async () => {
    const file = await makeSheet(['#ff0000', '#00ff00', '#0000ff']);
    const out = await cropUtil.cropFrontPanel(file);
    assert.ok(out, '应裁出正面格');
    const meta = await sharp(out).metadata();
    assert.ok(Math.abs(meta.width - PANEL_W) < 10, `宽度应≈一格 ${meta.width}`);
    const [r, g, b] = await centerPixel(out);
    assert.ok(r > 200 && g < 60 && b < 60, `应取红色第 1 格，实际 ${r},${g},${b}`);
  });

  it('旧四格（脸特写 | 正面 | 背面 | 侧脸）仍取第 2 格', async () => {
    const file = await makeSheet(['#ff0000', '#00ff00', '#0000ff', '#ffff00']);
    const out = await cropUtil.cropFrontPanel(file);
    assert.ok(out);
    const [r, g, b] = await centerPixel(out);
    assert.ok(r < 60 && g > 200 && b < 60, `应取绿色第 2 格，实际 ${r},${g},${b}`);
  });

  it('单张竖图不当设定图处理', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'single-'));
    const file = path.join(dir, 'single.png');
    await sharp({ create: { width: 400, height: 600, channels: 3, background: '#888888' } }).png().toFile(file);
    assert.equal(await cropUtil.cropFrontPanel(file), null);
  });
});
