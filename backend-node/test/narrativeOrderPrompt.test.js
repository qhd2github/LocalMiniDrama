'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const promptI18n = require('../src/services/promptI18n');

describe('narrative causality, blocking and dialogue-performance prompts', () => {
  it('script prompt requires arrival before address and two-sided dialogue', () => {
    const zh = promptI18n.getStoryExpansionSystemPrompt({ app: { language: 'zh' }, style: {} }, 1);
    assert.match(zh, /先因后果、先入画后开口/);
    assert.match(zh, /禁止先让屋里人发问或回应，下一行才补写对方推门进来/);
    assert.match(zh, /人物位置是否连续/);
    assert.match(zh, /对话要有双方表演/);
    assert.match(zh, /输出前逐场自检/);

    const en = promptI18n.getStoryExpansionSystemPrompt({ app: { language: 'en' }, style: {} }, 1);
    assert.match(en, /Cause before effect; arrival before address/);
    assert.match(en, /Dialogue is two-sided performance/);
    assert.match(en, /Before output, self-check/);
  });

  it('classic storyboard prompt locks blocking and requires both parties to perform', () => {
    const zh = promptI18n.getStoryboardSystemPrompt({ app: { language: 'zh' }, style: {} });
    assert.match(zh, /先因后果、先入画后开口（硬性）/);
    assert.match(zh, /站位连戏（硬性）/);
    assert.match(zh, /对话双方都要有戏（硬性）/);
    assert.match(zh, /台词的对象必须已经在场/);

    const zhSuffix = promptI18n.getStoryboardUserPromptSuffix({ app: { language: 'zh' }, style: {} }, null);
    assert.match(zhSuffix, /每句台词的对象必须已经在场/);
    assert.match(zhSuffix, /相邻镜头保持人物的画面左\/中\/右、朝向、距离/);
    assert.match(zhSuffix, /对话双演/);

    const en = promptI18n.getStoryboardSystemPrompt({ app: { language: 'en' }, style: {} });
    assert.match(en, /Cause before effect; arrival before address \(hard rule\)/);
    assert.match(en, /Blocking continuity \(hard rule\)/);
    assert.match(en, /Two-sided dialogue performance \(hard rule\)/);
  });

  it('universal omni spec and segment prompt repeat the same order/blocking rules', () => {
    const zhSpec = promptI18n.getUniversalOmniMultiBeatFormatSpec({ app: { language: 'zh' }, style: {} });
    assert.match(zhSpec, /先因后果、先入画后开口（硬性）/);
    assert.match(zhSpec, /入场 beat 必须排在任何对其的台词\/反应之前/);
    assert.match(zhSpec, /对话双演（硬性）/);
    assert.match(zhSpec, /站位连戏（硬性）/);
    assert.match(zhSpec, /默认单拍（硬性）/);

    const enSpec = promptI18n.getUniversalOmniMultiBeatFormatSpec({ app: { language: 'en' }, style: {} });
    assert.match(enSpec, /CAUSALITY & PRESENCE/);
    assert.match(enSpec, /TWO-SIDED DIALOGUE/);
    assert.match(enSpec, /BLOCKING LOCK/);
    assert.match(enSpec, /DEFAULT SINGLE BEAT/);

    const segmentPrompt = promptI18n.getUniversalOmniSegmentPrompt();
    assert.match(segmentPrompt, /Order, blocking and two-sided dialogue \(hard rules\)/);
    assert.match(segmentPrompt, /Cause before effect; arrival before address/);
  });
});
