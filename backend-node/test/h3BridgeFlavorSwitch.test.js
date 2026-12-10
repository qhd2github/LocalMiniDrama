'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const h3 = require('../src/services/h3UniversalPrompt');

test('remapPictureIndexes：衔接首帧变 Picture 1，其余顺延，且不链式覆盖', () => {
  const text = '环境参考 @图片1；人物 @图片2；@图片3 是上一镜末帧，从 @图片3 的画面接续';
  const out = h3.remapPictureIndexes(text, (n) => (n === 3 ? 1 : n + 1));
  assert.match(out, /环境参考 @图片2；人物 @图片3；@图片1 是上一镜末帧，从 @图片1 的画面接续/);
});

test('remapPictureIndexes：非法映射原样保留', () => {
  const text = '@图片1 场景';
  assert.equal(h3.remapPictureIndexes(text, () => 0), text);
  assert.equal(h3.remapPictureIndexes(text, null), text);
});

test('首尾帧提示词：base 三字段（含 overall_soundscape / non_diegetic_music）', () => {
  const conv = h3.toH3FieldsPrompt('画面风格和类型: 古装, 电影风格\n分镜1： 8秒: 镜头跟拍 @图片1，他跨出门槛走进院中，停在炭盆旁。', {
    mode: 'FL2VA',
    durationSec: 8,
    pictureCount: 3,
    styleEn: 'cinematic',
  });
  assert.match(conv.prompt, /integrated_multimodal_description:/);
  assert.match(conv.prompt, /overall_soundscape:/);
  assert.match(conv.prompt, /non_diegetic_music:/);
  assert.doesNotMatch(conv.prompt, /subject_definitions/, 'FL2VA 不应产出 Ref2VA 的六段式');
  assert.match(conv.prompt, /<Picture 1>/);
});

test('h3ModeFor：只有首帧 → I2VA；首+尾 → FL2VA', () => {
  assert.equal(h3.h3ModeFor({ hasFirstFrame: true }), 'I2VA');
  assert.equal(h3.h3ModeFor({ hasFirstFrame: true, hasLastFrame: true }), 'FL2VA');
  assert.equal(h3.h3ModeFor({ hasFirstFrame: true, refCount: 2 }), 'Ref2VA');
});
