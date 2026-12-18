const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const promptI18n = require('../src/services/promptI18n');

describe('classic storyboard prompt contract', () => {
  it('uses one action beat per shot and asks for cinematic scene and emotion', () => {
    const zh = promptI18n.getStoryboardSystemPrompt({ app: { language: 'zh' }, style: {} });
    assert.doesNotMatch(zh, /1-4个快速连续的内部切镜/);
    assert.match(zh, /一镜一动作节拍/);
    assert.match(zh, /禁止内部切镜/);
    assert.match(zh, /镜头语言/);
    assert.match(zh, /可见表演/);
    assert.match(zh, /每一句对白都必须在某个分镜的 dialogue 字段中逐字出现/);
  });

  it('mirrors the classic constraint in every required field of the user suffix', () => {
    const zh = promptI18n.getStoryboardUserPromptSuffix({ app: { language: 'zh' }, style: {} }, null);
    assert.match(zh, /禁止内部切镜/);
    assert.doesNotMatch(zh, /可包含内部多切镜序列/);
    assert.match(zh, /镜头语言/);
    assert.match(zh, /渲染人物情绪/);
    assert.match(zh, /layout_description/);
    assert.match(zh, /emotion_intensity/);
    assert.match(zh, /无对白动作镜/);
    assert.match(zh, /含对白镜/);
    assert.match(zh, /剧本中每一句对白都必须在某个分镜的 dialogue 字段中逐字出现/);
  });

  it('mirrors the classic contract in English prompts', () => {
    const en = promptI18n.getStoryboardSystemPrompt({ app: { language: 'en' }, style: {} });
    assert.doesNotMatch(en, /1-4 rapid internal cuts/);
    assert.match(en, /One Action Beat per Shot/);
    assert.match(en, /Cinematic design is mandatory/);
    assert.match(en, /Every spoken line in the script must appear verbatim/);

    const suffix = promptI18n.getStoryboardUserPromptSuffix({ app: { language: 'en' }, style: {} }, null);
    assert.match(suffix, /CINEMATIC DESIGN \(mandatory\)/);
    assert.match(suffix, /Script dialogue coverage/);
    assert.match(suffix, /no internal cuts/);
    assert.match(suffix, /layout_description/);
    assert.match(suffix, /dialogue shots may extend/);
  });

  it('keeps universal omni as a separate opt-in multi-beat mode instead of forcing classic one-action rules', () => {
    const zhSystem = promptI18n.getStoryboardSystemPrompt(
      { app: { language: 'zh' }, style: {} },
      { universalOmni: true }
    );
    assert.match(zhSystem, /单镜头分镜（全能模式）/);
    assert.match(zhSystem, /默认每个分镜就是一个连续镜头/);
    assert.match(zhSystem, /每个 beat/);
    assert.doesNotMatch(zhSystem, /一镜一动作节拍（经典模式）/);

    const zhSuffix = promptI18n.getStoryboardUserPromptSuffix(
      { app: { language: 'zh' }, style: {} },
      null,
      { universalOmni: true }
    );
    assert.match(zhSuffix, /默认每个分镜只有一个 beat（M=1）/);
    assert.match(zhSuffix, /universal_segment_text/);
    assert.match(zhSuffix, /含对白 beat/);
    assert.match(zhSuffix, /creation_mode/);
    assert.doesNotMatch(zhSuffix, /禁止内部切镜/);
    assert.doesNotMatch(zhSuffix, /无对白动作镜不超过/);

    const enSystem = promptI18n.getStoryboardSystemPrompt(
      { app: { language: 'en' }, style: {} },
      { universalOmni: true }
    );
    assert.match(enSystem, /Single-Shot Storyboard \(Universal Mode\)/);
    assert.match(enSystem, /ONE continuous shot by default|ONE beat by default/);
    assert.match(enSystem, /UNIVERSAL OMNI mode is active/);
    assert.doesNotMatch(enSystem, /One Action Beat per Shot \(Classic Mode\)/);

    const enSuffix = promptI18n.getStoryboardUserPromptSuffix(
      { app: { language: 'en' }, style: {} },
      null,
      { universalOmni: true }
    );
    assert.match(enSuffix, /is ONE beat by default \(M=1\)/);
    assert.match(enSuffix, /UNIVERSAL BEAT TARGETS/);
    assert.doesNotMatch(enSuffix, /Never write internal cuts/);
  });

  it('keeps the count target soft instead of overriding the one-action and dialogue rules', () => {
    const zhCount = promptI18n.formatUserPrompt({ app: { language: 'zh' } }, 'storyboard_count_constraint', 18);
    assert.match(zhCount, /规划目标/);
    assert.match(zhCount, /严禁为了凑数量合并独立动作/);
    assert.doesNotMatch(zhCount, /请务必合并或拆分动作/);
    const enCount = promptI18n.formatUserPrompt({ app: { language: 'en' } }, 'storyboard_count_constraint', 18);
    assert.match(enCount, /planning target/);
    assert.match(enCount, /Never merge independent actions/);
  });

  it('makes the editable storyboard suffix use the same runtime prompt', () => {
    const editable = promptI18n.getDefaultPromptBody('storyboard_user_suffix');
    const runtime = promptI18n.getStoryboardUserPromptSuffix({ app: { language: 'zh' }, style: {} }, null);
    assert.equal(editable, runtime);
  });
});
