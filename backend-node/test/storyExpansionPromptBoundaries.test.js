const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const promptI18n = require('../src/services/promptI18n');

describe('story expansion prompt asset-boundary rules', () => {
  it('requires concise cast/scenes/props and action-first writing in Chinese', () => {
    const prompt = promptI18n.getStoryExpansionSystemPrompt({ app: { language: 'zh' }, style: {} }, 1);
    assert.match(prompt, /全片台词不超过 10 句/);
    assert.match(prompt, /有名角色不超过 5 个/);
    assert.match(prompt, /全片 3~4 场，场景尽量不超过 3 个/);
    assert.match(prompt, /关键道具给固定名称和可建模的外形特征/);
    assert.match(prompt, /△动作行是剧本主体/);
    assert.match(prompt, /不写分镜、镜头编号、景别和运镜/);
  });

  it('mirrors the same boundaries in English', () => {
    const prompt = promptI18n.getStoryExpansionSystemPrompt({ app: { language: 'en' }, style: {} }, 1);
    assert.match(prompt, /Scene headings name reusable locations only/);
    assert.match(prompt, /one stable name or codename/);
    assert.match(prompt, /every named character physically present in that scene/);
    assert.match(prompt, /every action line must name the acting character/);
    assert.match(prompt, /Key props get one reusable name/);
  });
});
