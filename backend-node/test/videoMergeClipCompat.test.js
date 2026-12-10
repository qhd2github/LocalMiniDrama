'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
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
  assert.match(r.reason, /resolution 854x480/);
  assert.equal(r.width, 1280, '归一化目标尺寸取第一段');
});

test('重编码参数会强制目标尺寸 + 方形像素 + 帧率', () => {
  const args = buildConcatArgs('list.txt', 'out.mp4', true, { width: 1280, height: 720, fps: 24 });
  const vf = args[args.indexOf('-vf') + 1];
  assert.match(vf, /scale=1280:720/);
  assert.match(vf, /pad=1280:720/);
  assert.match(vf, /setsar=1/);
  assert.match(vf, /fps=24/);
});
