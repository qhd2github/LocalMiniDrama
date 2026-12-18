const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const promptI18n = require('../src/services/promptI18n');

describe('story expansion prompt asset-boundary rules', () => {
  it('requires reusable scene headings and stable character names in Chinese', () => {
    const prompt = promptI18n.getStoryExpansionSystemPrompt({ app: { language: 'zh' }, style: {} }, 1);
    assert.match(prompt, /场景头只写可复用地点/);
    assert.match(prompt, /不写机位、方位或局部/);
    assert.match(prompt, /有台词、推动剧情或反复出现的角色/);
    assert.match(prompt, /固定姓名或代号/);
    assert.match(prompt, /「人物：」行只列本场实际出现在画面中的有名角色/);
    assert.match(prompt, /多人同场时，动作行必须写明动作主体/);
    assert.match(prompt, /关键道具首次出现时给出可复用名称/);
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
