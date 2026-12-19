'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const promptI18n = require('../src/services/promptI18n');

describe('narrative causality, blocking and dialogue-performance prompts', () => {
  it('Chinese script prompt is the action-first 3D comedy brief; English keeps arrival before address and two-sided dialogue', () => {
    const zh = promptI18n.getStoryExpansionSystemPrompt({ app: { language: 'zh' }, style: {} }, 1);
    assert.match(zh, /你是一位 3D 动画电影编剧/);
    assert.match(zh, /用动作讲故事/);
    assert.match(zh, /△动作行是剧本主体/);
    assert.match(zh, /输出前自检/);

    const en = promptI18n.getStoryExpansionSystemPrompt({ app: { language: 'en' }, style: {} }, 1);
    assert.match(en, /Cause before effect; arrival before address/);
    assert.match(en, /Dialogue is two-sided performance/);
    assert.match(en, /Before output, self-check/);
  });

  it('classic storyboard prompt locks blocking and requires both parties to perform', () => {
    const zh = promptI18n.getStoryboardSystemPrompt({ app: { language: 'zh' }, style: {} });
    assert.match(zh, /先因后果：人物先入画才能被回应或对话/);
    assert.match(zh, /连戏：位置只能因可见动作而改变/);
    assert.match(zh, /对话双演：含对白的镜头写说话人的表情/);
    assert.match(zh, /台词对象必须已入画/);

    const zhSuffix = promptI18n.getStoryboardUserPromptSuffix({ app: { language: 'zh' }, style: {} }, null);
    assert.match(zhSuffix, /每句台词的对象必须已经在场/);
    assert.match(zhSuffix, /相邻镜头保持人物的位置、朝向、距离/);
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
