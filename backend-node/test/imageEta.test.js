'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { parseSize, median, toSamples, estimateImageSeconds } = require('../src/utils/imageEta');

const now = Date.now();
const iso = (msAgo) => new Date(now - msAgo).toISOString();
/** 一条耗时 seconds 秒的完成记录 */
const row = (size, seconds) => ({
  size,
  created_at: iso(seconds * 1000),
  completed_at: iso(0),
});

test('parseSize 解析 x / * / × 三种写法', () => {
  assert.deepEqual(parseSize('1280x720'), { w: 1280, h: 720, mp: 0.9216 });
  assert.equal(parseSize('1280*720').w, 1280);
  assert.equal(parseSize('1280×720').h, 720);
  assert.equal(parseSize('bad'), null);
});

test('median 处理奇偶与非法值', () => {
  assert.equal(median([5, 1, 3]), 3);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([0, null, NaN, -3]), 0);
});

test('toSamples 丢弃缺时间/超长（>10 分钟）记录', () => {
  const rows = [row('1280x720', 20), { size: '1280x720' }, row('1280x720', 900)];
  assert.equal(toSamples(rows).length, 1);
  assert.equal(toSamples(rows)[0].seconds, 20);
});

test('同尺寸取中位数（抗冷启动）', () => {
  const rows = [row('1280x720', 120), row('1280x720', 20), row('1280x720', 18), row('1280x720', 22)];
  const est = estimateImageSeconds(rows, '1280x720');
  assert.equal(est.basis, 'exact');
  assert.equal(est.samples, 4);
  assert.equal(est.seconds, 21); // median(18,20,22,120) = 21
});

test('无同尺寸时按像素比缩放', () => {
  // 1024x1024 (1.05MP) 实测 30s → 目标 1536x864 (1.33MP，差 26%，超出 15% 容差) 应 ≈ 38s
  const rows = [row('1024x1024', 30)];
  const est = estimateImageSeconds(rows, '1536x864');
  assert.equal(est.basis, 'scaled');
  assert.equal(est.from_size, '1024x1024');
  assert.ok(est.seconds >= 35 && est.seconds <= 40, `got ${est.seconds}`);
});

test('面积差 15% 以内仍按同尺寸处理（不缩放）', () => {
  // 1024x1024 (1.049MP) 与 1280x720 (0.922MP) 差 13.8% → exact
  const est = estimateImageSeconds([row('1024x1024', 30)], '1280x720');
  assert.equal(est.basis, 'exact');
  assert.equal(est.seconds, 30);
});

test('16:9 的 1536 长边（1536x864）与 1536x864 历史匹配为 exact', () => {
  const rows = [row('1536x864', 12), row('1536x864', 14)];
  const est = estimateImageSeconds(rows, '1536x864');
  assert.equal(est.basis, 'exact');
  assert.equal(est.seconds, 13);
});

test('无数据 / 目标尺寸非法返回 none', () => {
  assert.equal(estimateImageSeconds([], '1280x720').basis, 'none');
  assert.equal(estimateImageSeconds([row('1280x720', 10)], 'bad').basis, 'none');
});
