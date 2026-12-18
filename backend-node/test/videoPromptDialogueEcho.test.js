const test = require('node:test');
const assert = require('node:assert/strict');
const promptI18n = require('../src/services/promptI18n');

test('中文分镜生成提示词：台词只在引号内出现一次，动作/音效不得复述', () => {
  const system = promptI18n.getStoryboardSystemPrompt({ app: { language: 'zh' } });
  const suffix = promptI18n.getStoryboardUserPromptSuffix({ app: { language: 'zh' } }, null);
  const spec = promptI18n.getUniversalOmniMultiBeatFormatSpec({ language: 'zh' });
  assert.match(system, /台词只出现一次/);
  assert.match(system, /台词原文只在 dialogue 出现，其他字段不复述/);
  assert.match(system, /话音收尾时、句尾停顿处/);
  assert.match(system, /sound_effect/);
  assert.match(suffix, /台词原词不复述（硬性）/);
  assert.match(suffix, /同一句台词只在 dialogue 出现一次/);
  assert.match(suffix, /话音收尾时/);
  assert.match(suffix, /说到后半句时/);
  assert.match(suffix, /念到最后一个字时/);
  assert.match(spec, /台词只出现一次/);
  assert.match(spec, /话音收尾时/);
  assert.match(spec, /说到后半句时/);
  assert.match(spec, /念到最后一个字时/);
});

test('英文分镜生成提示词：不得在动作/音效中复述台词', () => {
  const system = promptI18n.getStoryboardSystemPrompt({ app: { language: 'en' } });
  const suffix = promptI18n.getStoryboardUserPromptSuffix({ app: { language: 'en' } }, null);
  const spec = promptI18n.getUniversalOmniMultiBeatFormatSpec({ app: { language: 'en' } });
  for (const text of [system, suffix, spec]) {
    assert.match(text, /never repeat|Never repeat/i);
    assert.match(text, /as the line ends/i);
    assert.match(text, /midway through the second half/i);
    assert.match(text, /on the final word/i);
  }
  assert.match(spec, /音效:/);
});

test('全能提示词生成/润色和锁定规则都带不复述台词要求', () => {
  const base = promptI18n.getUniversalOmniSegmentPrompt();
  const polish = promptI18n.getUniversalOmniPolishPrompt();
  assert.match(base, /Each line appears only once, inside its quotes/);
  assert.match(polish, /No dialogue echo/);
  const locked = promptI18n.getLockedSuffix('storyboard_system');
  assert.match(locked, /台词只出现一次/);
  assert.match(locked, /话音收尾时/);
});

test('项目使用自定义分镜提示词时，也会追加台词不复述的锁定规则', () => {
  promptI18n.setOverrideInMemory('storyboard_system', '自定义分镜规则');
  try {
    const zh = promptI18n.getStoryboardSystemPrompt({ app: { language: 'zh' } });
    const universal = promptI18n.getStoryboardSystemPrompt(
      { app: { language: 'zh' } },
      { universalOmni: true }
    );
    for (const text of [zh, universal]) {
      assert.match(text, /自定义分镜规则/);
      assert.match(text, /【台词只出现一次】/);
      assert.match(text, /话音收尾时/);
    }
  } finally {
    promptI18n.clearOverrideInMemory('storyboard_system');
  }
});

test('全能提示词生成/润色会参考分镜拆解提示词里的规则，但不带分镜 JSON 输出段', () => {
  promptI18n.setOverrideInMemory(
    'storyboard_system',
    [
      '【角色】分镜师',
      '【规则冲突时的优先级】自定义优先级ABC',
      '【分镜拆解原则】',
      '   - **自定义规则XYZ**：镜头必须严格按此规则拍摄。',
      '   - **输出前逐镜自查**：',
      '     * 这里会再输出 JSON',
      '【视频生成适配规则】',
      '   - **自定义适配规则UVW**：台词只在引号内出现一次，动作/音效不复述。',
      '【输出要求】返回一个 JSON 数组',
    ].join('\n')
  );
  try {
    const base = promptI18n.getUniversalOmniSegmentPrompt();
    const polish = promptI18n.getUniversalOmniPolishPrompt();
    for (const text of [base, polish]) {
      assert.match(text, /\[PROJECT STORYBOARD RULES — REFERENCE\]/);
      assert.match(text, /自定义优先级ABC/);
      assert.match(text, /自定义规则XYZ/);
      assert.match(text, /【视频生成适配规则】/);
      assert.match(text, /自定义适配规则UVW/);
      assert.doesNotMatch(text, /这里会再输出 JSON/);
      assert.doesNotMatch(text, /【输出要求】/);
    }
  } finally {
    promptI18n.clearOverrideInMemory('storyboard_system');
  }
});

test('没有自定义分镜提示词时，全能提示词默认参考内置分镜规则', () => {
  const base = promptI18n.getUniversalOmniSegmentPrompt();
  assert.match(base, /\[PROJECT STORYBOARD RULES — REFERENCE\]/);
  assert.match(base, /【核心规则】/);
  assert.match(base, /台词只出现一次/);
});
