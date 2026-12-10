'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const u = require('../src/services/universalSegmentDurationNormalize');

const HEAD = [
  '画面风格和类型: 中国历史古装剧风格, 电影风格, 高清画质',
  '生成一个由以下1个分镜组成的视频。',
  '环境、光影与陈设定性参考 @图片1。须单镜头完整连续画面。',
];

test('按 12 字/秒 推算时长：4 秒塞 96 字 → 需要 8 秒', () => {
  const body = '分镜1： 4秒: ' + '他'.repeat(96);
  const est = u.estimateUniversalSegmentSeconds([...HEAD, body].join('\n'));
  assert.equal(est.neededSeconds, 8);
  assert.equal(est.beats.length, 1);
  assert.equal(est.beats[0].chars, 96);
});

test('不超预算时不加时长；夹在 4–15 秒之间', () => {
  const short = [...HEAD, '分镜1： 4秒: ' + '他'.repeat(20)].join('\n');
  assert.equal(u.estimateUniversalSegmentSeconds(short).neededSeconds, 4, '太短也给最小 4 秒');
  const long = [...HEAD, '分镜1： 5秒: ' + '他'.repeat(400)].join('\n');
  assert.equal(u.estimateUniversalSegmentSeconds(long).neededSeconds, 15, '上限 15 秒');
});

test('多拍：各拍按字数分别估算后求和；音效/配乐行不计入', () => {
  const text = [...HEAD,
    '分镜1： 3秒: ' + '他'.repeat(30),
    '分镜2： 2秒: ' + '她'.repeat(48),
    '音效：炭火轻爆，窗外风过松枝',
    '配乐：低音弦乐缓入',
  ].join('\n');
  const est = u.estimateUniversalSegmentSeconds(text);
  assert.deepEqual(est.beats.map((b) => b.seconds), [3, 4]);
  assert.equal(est.neededSeconds, 7);
});

test('没有分镜行时返回 null（不瞎改时长）', () => {
  assert.equal(u.estimateUniversalSegmentSeconds('一段没有分镜标记的文案'), null);
  assert.equal(u.estimateUniversalSegmentSeconds(''), null);
});
