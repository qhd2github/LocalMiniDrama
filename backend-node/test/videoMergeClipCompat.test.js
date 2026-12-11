'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { probeClipsCompatible, buildConcatArgs } = require('../src/services/videoMergeService');

const log = { info() {}, warn() {}, error() {} };
const D = 'data/storage/projects/0001_20261130_白水布衣/videos';
const A = `${D}/vg_36_3cfc5a4e.mp4`;   // 1280x720@24
const B = `${D}/vg_45_5f3a1270.mp4`;   // 1280x720@24
const SMALL = `${D}/vg_5_9ee8b3f2.mp4`; // 854x480

test('同规格片段判定为流拷贝安全', () => {
  const r = probeClipsCompatible([A, B], log);
  assert.equal(r.compatible, true, r.reason);
  assert.equal(r.width, 1280);
  assert.equal(r.height, 720);
  assert.equal(r.fps, 24);
});

test('混入不同分辨率的片段 → 不可流拷贝（否则播放器会把某段压扁）', () => {
  const r = probeClipsCompatible([A, SMALL], log);
  assert.equal(r.compatible, false);
  assert.match(r.reason, /规格不一致/);
  assert.match(r.reason, /854x480/);
  assert.equal(r.width, 1280, '归一化目标尺寸取众数');
});

test('众数决定目标规格：2 条 1280x720 + 1 条异常高度 → 目标取多数派', (t) => {
  // 用 ffmpeg 现场造一条「非 720」的片段（H3 按 megapixels 出图会得到 736/1088 这类高度），
  // 避免依赖历史文件（归一化修好后那种文件就不存在了）
  const { spawnSync } = require('child_process');
  const { getFfmpegPath } = require('../src/utils/ffmpegPath');
  const ffmpeg = getFfmpegPath();
  const odd = path.join(os.tmpdir(), `lmd_odd_${Date.now()}.mp4`);
  const r0 = spawnSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'color=c=gray:s=1280x736:d=1:r=24', '-pix_fmt', 'yuv420p', odd], { encoding: 'utf8' });
  if (r0.status !== 0) { t.skip('ffmpeg 不可用，跳过'); return; }
  try {
    const r = probeClipsCompatible([A, odd, B], log);
    assert.equal(r.compatible, false);
    assert.equal(r.width, 1280);
    assert.equal(r.height, 720, '目标应为多数派的 720，而不是异常片段的高度');
  } finally {
    try { fs.unlinkSync(odd); } catch (_) {}
  }
});

test('重编码参数会强制目标尺寸 + 方形像素 + 帧率', () => {
  const args = buildConcatArgs('list.txt', 'out.mp4', true, { width: 1280, height: 720, fps: 24 });
  const vf = args[args.indexOf('-vf') + 1];
  assert.match(vf, /scale=1280:720/);
  assert.match(vf, /pad=1280:720/);
  assert.match(vf, /setsar=1/);
  assert.match(vf, /fps=24/);
});
