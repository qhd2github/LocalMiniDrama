const test = require('node:test');
const assert = require('node:assert/strict');
const promptI18n = require('../src/services/promptI18n');

const HEADER = '[PROJECT STORYBOARD OUTPUT REQUIREMENTS — CONTENT REFERENCE]';

test('未自定义分镜输出格式要求时，全能提示词仍使用内置默认要求作为参考', () => {
  promptI18n.clearOverrideInMemory('storyboard_user_suffix');
  const base = promptI18n.getUniversalOmniSegmentPrompt();
  const polish = promptI18n.getUniversalOmniPolishPrompt();
  for (const text of [base, polish]) {
    assert.ok(text.includes(HEADER));
    assert.match(text, /【设定卡】/);
    assert.match(text, /【站位表规则（硬性）】/);
  }
});

test('自定义分镜输出格式要求会进入全能提示词的生成与润色，并剥离 JSON 输出指令', () => {
  promptI18n.setOverrideInMemory(
    'storyboard_user_suffix',
    [
      '【分镜要素】自定义要素ABC：每个镜头必须交代前景遮挡与光源方向。',
      '【运镜要求】自定义运镜DEF：只允许缓推或固定机位。',
      '【输出格式】返回一个JSON数组，每个元素是一个镜头对象，必须只返回纯JSON。',
    ].join('\n')
  );
  try {
    const base = promptI18n.getUniversalOmniSegmentPrompt();
    const polish = promptI18n.getUniversalOmniPolishPrompt();
    for (const text of [base, polish]) {
      assert.ok(text.includes(HEADER));
      assert.match(text, /自定义要素ABC/);
      assert.match(text, /自定义运镜DEF/);
      assert.doesNotMatch(text, /返回一个JSON数组/);
      // 全能提示词的输出契约仍然保留且声明优先
      assert.match(text, /Output structure \(no lines before or after this block\)/);
      assert.match(text, /universal prompt output format and the reference-slot rules above always take precedence/);
    }
  } finally {
    promptI18n.clearOverrideInMemory('storyboard_user_suffix');
  }
});

test('自定义分镜输出格式要求不影响分镜拆解自身注入', () => {
  promptI18n.setOverrideInMemory('storyboard_user_suffix', '自定义格式要求XYZ');
  try {
    const suffix = promptI18n.getStoryboardUserPromptSuffix({ app: { language: 'zh' } }, null);
    assert.match(suffix, /自定义格式要求XYZ/);
    assert.match(suffix, /【输出格式】返回一个JSON数组/);
  } finally {
    promptI18n.clearOverrideInMemory('storyboard_user_suffix');
  }
});
