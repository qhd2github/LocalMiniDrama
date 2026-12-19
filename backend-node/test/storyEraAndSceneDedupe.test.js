'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ERA, detectStoryEra, getStoryEraGuidance } = require('../src/utils/storyEra');
const { dedupeScenesByLocation, normalizeSceneLocationKey } = require('../src/utils/sceneDedupe');

test('detects an ancient Chinese story from the script and emits architecture guidance', () => {
  const script = '中国古代县衙公堂，县太爷一拍惊堂木。院中青铜大钟，泥瓦匠与官差围在公堂前。';
  const era = detectStoryEra(script, {});
  assert.equal(era, ERA.ANCIENT_CHINA);
  assert.match(getStoryEraGuidance(era, 'zh'), /青砖黛瓦|木构梁柱/);
  assert.match(getStoryEraGuidance(era, 'en'), /ancient China|timber beams/i);
});

test('detects a modern story and respects explicit story style', () => {
  assert.equal(detectStoryEra('她在办公室拿起手机，看见公司群里的消息。', {}), ERA.MODERN_CONTEMPORARY);
  assert.equal(detectStoryEra('古代县衙。', { storyStyle: 'modern' }), ERA.MODERN_CONTEMPORARY);
  assert.equal(detectStoryEra('她在客厅里打电话。', { storyStyle: 'ancient' }), ERA.ANCIENT_CHINA);
});

test('dedupes the same location across relative times and prop-state changes', () => {
  const scenes = [
    { location: '范氏旧宅院墙外', time: '清晨', prompt: '院墙外' },
    { location: '范氏旧宅院中', time: '清晨', prompt: '大钟完好' },
    { location: '范氏旧宅院中', time: '片刻后', prompt: '大钟轻微撞击' },
    { location: '范氏旧宅院中（钟裂开）', time: '紧接', prompt: '大钟裂开' },
    { location: '范氏旧宅院中', time: '稍后', prompt: '大钟碎成两半' },
    { location: '巷口', time: '稍后', prompt: '巷口' },
  ];
  const out = dedupeScenesByLocation(scenes);
  assert.deepEqual(out.map((s) => s.location), ['范氏旧宅院墙外', '范氏旧宅院中', '巷口']);
  assert.equal(out[1].time, '清晨');
  assert.equal(out[1].prompt, '大钟完好');
});

test('uses a concrete later time when the first kept entry is only relative', () => {
  const out = dedupeScenesByLocation([
    { location: '院中', time: '片刻后', prompt: 'a' },
    { location: '院中', time: '黄昏', prompt: 'b' },
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].time, '黄昏');
});

test('normalizes whitespace, decoration and state parentheses but not distinct rooms', () => {
  assert.equal(normalizeSceneLocationKey(' 外景·范氏旧宅院中（钟裂开） '), normalizeSceneLocationKey('范氏旧宅院中'));
  assert.notEqual(normalizeSceneLocationKey('范氏旧宅院中'), normalizeSceneLocationKey('范氏旧宅院墙外'));
});
