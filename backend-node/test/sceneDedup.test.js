const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const promptI18n = require('../src/services/promptI18n');
const {
  dedupeScenesByLocationTime,
  normalizeSceneLocation,
} = require('../src/utils/sceneDedup');

describe('scene extraction dedupe', () => {
  it('collapses repeated location+time entries and keeps the first state', () => {
    const list = [
      { location: '阴家柴房', time: '夜', prompt: '门闩落下' },
      { location: '阴家·柴房', time: ' 夜 ', prompt: '纸灰' },
      { location: '阴家 柴房', time: '夜', prompt: '断绳铜钱' },
      { location: '阴家·柴房', time: '夜', prompt: '断簪' },
    ];
    const out = dedupeScenesByLocationTime(list);
    assert.equal(out.length, 1);
    assert.equal(out[0].prompt, '门闩落下');
  });

  it('keeps the same location at different times', () => {
    const list = [
      { location: '阴家柴房', time: '夜', prompt: 'a' },
      { location: '阴家柴房', time: '清晨', prompt: 'b' },
    ];
    assert.equal(dedupeScenesByLocationTime(list).length, 2);
  });

  it('normalizes English case and does not mutate input order', () => {
    const list = [
      { location: 'Temple Hall', time: 'Night', prompt: 'first' },
      { location: 'temple hall', time: 'night', prompt: 'second' },
    ];
    const out = dedupeScenesByLocationTime(list);
    assert.equal(out.length, 1);
    assert.equal(out[0].prompt, 'first');
    assert.equal(list.length, 2);
  });

  it('does not collapse entries whose location and time are both blank', () => {
    const list = [
      { location: '', time: '', prompt: 'unknown-1' },
      { location: '', time: '', prompt: 'unknown-2' },
    ];
    assert.equal(dedupeScenesByLocationTime(list).length, 2);
  });

  it('exposes a stable normalized location key', () => {
    assert.equal(normalizeSceneLocation(' 阴家·柴房 '), normalizeSceneLocation('阴家柴房'));
  });

  it('tells the model one reusable base per location, match the era, and omit transient states', () => {
    const zh = promptI18n.getSceneExtractionPrompt({ app: { language: 'zh' }, style: {} }, '');
    assert.match(zh, /同一个地点默认只输出一条场景/);
    assert.match(zh, /time 只写真实时段/);
    assert.match(zh, /时代背景/);
    assert.match(zh, /不要.*临时道具或状态/);
    const en = promptI18n.getSceneExtractionPrompt({ app: { language: 'en' }, style: {} }, '');
    assert.match(en, /exactly ONE entry per unique LOCATION/i);
    assert.match(en, /historical period \/ background time/i);
    assert.match(en, /transient props or one-beat states/i);
  });
});
