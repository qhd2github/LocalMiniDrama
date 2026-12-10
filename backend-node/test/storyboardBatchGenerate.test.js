'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const sb = require('../src/services/episodeStoryboardService');

const ROWS = [
  { storyboard_number: 1, title: '开场', action: '推门而入', dialogue: '谁？' },
  { storyboard_number: 2, title: '对峙', action: '拔刀', dialogue: '' },
];

test('applyBatchNumbering：截到 N 条并从「已有最大镜号+1」重编号', () => {
  const shots = Array.from({ length: 7 }, (_, i) => ({ shot_number: i + 1, title: 't' + (i + 1) }));
  const out = sb.applyBatchNumbering(shots, 12, 5);
  assert.equal(out.length, 5, '只保留前 5 条');
  assert.deepEqual(out.map((x) => x.storyboard_number), [13, 14, 15, 16, 17]);
  assert.deepEqual(out.map((x) => x.shot_number), [13, 14, 15, 16, 17], 'shot_number 同步（AI 常自己从 1 编）');
  assert.equal(out[0].title, 't1', '保留模型返回的前 N 条内容');
});

test('applyBatchNumbering：不足 N 条时全保留；非法入参安全', () => {
  assert.equal(sb.applyBatchNumbering([{ title: 'a' }], 0, 5).length, 1);
  assert.deepEqual(sb.applyBatchNumbering([{ title: 'a' }], 3, 5)[0].storyboard_number, 4);
  assert.equal(sb.applyBatchNumbering(null, 2, 5).length, 0);
  assert.equal(sb.applyBatchNumbering([{ title: 'a' }], 2, 0).length, 0, 'batchSize=0 时不写');
});

test('buildBatchContinueBlock：带上已有分镜摘要与本批条数/镜号范围', () => {
  const block = sb.buildBatchContinueBlock({ rows: ROWS, batchN: 5, appendFrom: 2, includeNarration: true });
  assert.match(block, /EXISTING_STORYBOARDS（本集已生成 2 条/);
  assert.match(block, /#1｜标题：开场｜动作：推门而入｜台词：谁？/);
  assert.match(block, /只输出接下来的 5 条分镜/);
  assert.match(block, /镜号从 3 开始，连续递增到 7/);
  assert.match(block, /输出空数组/);
  // 剧情完整优先：不许为凑条数压缩剧情 / 跳到后面
  assert.match(block, /剧情完整优先/);
  assert.match(block, /不要为了凑条数压缩剧情/);
  assert.match(block, /若干日后/);
  // 不许跨幕求快 + 同幕优先（用户反馈：5 条直接跳到第三幕，剧情被压缩）
  assert.match(block, /不许跨幕求快/);
  assert.match(block, /一动作一镜头/);
  assert.match(block, /至少给 2–3 条分镜/);
  assert.match(block, /含 narration/);
});

test('buildBatchContinueBlock：带出「当前第几幕」上下文，续写先留在这一幕', () => {
  const block = sb.buildBatchContinueBlock({
    rows: [{ storyboard_number: 5, segment_index: 1, segment_title: '行宫降生', title: '取名文叔', action: '抱起襁褓' }],
    batchN: 5,
    appendFrom: 5,
  });
  assert.match(block, /#5｜幕：第2幕「行宫降生」｜/);
  assert.match(block, /本批从第 2 幕「行宫降生」里最后一条动作之后继续/);
});

test('buildBatchContinueBlock：没有已有分镜时从开头写；batchN=0 返回空串', () => {
  const first = sb.buildBatchContinueBlock({ rows: [], batchN: 5, appendFrom: 0 });
  assert.match(first, /本集还没有分镜，从剧本开头开始/);
  assert.match(first, /镜号从 1 开始，连续递增到 5/);
  assert.equal(sb.buildBatchContinueBlock({ rows: ROWS, batchN: 0, appendFrom: 2 }), '');
});
