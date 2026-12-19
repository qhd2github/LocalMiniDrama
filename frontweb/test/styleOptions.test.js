import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CUSTOM_STYLE_VALUE,
  generationStyleOptions,
  featuredStyleOptions,
  stylePromptMetadataForSave,
  findStyleOption,
  getStyleLabel,
  getStyleDefaultPrompts,
  getStylePromptEn,
  getStylePromptZh,
  getStyleRecommendedWorkflows,
  resolveStylePromptsFromDrama,
  legacyAutoStylePromptsV1,
} from '../src/constants/styleOptions.js'

test('preset returns zh/en prompts', () => {
  const m = stylePromptMetadataForSave('realistic')
  assert.ok(m.style_prompt_zh.includes('写实'))
  assert.ok(m.style_prompt_en.includes('photorealistic'))
})

test('empty style clears prompts', () => {
  assert.deepEqual(stylePromptMetadataForSave(''), {
    style_prompt_zh: '',
    style_prompt_en: '',
  })
})

test('custom with prompt writes same zh/en', () => {
  const desc = '赛博朋克水墨，霓虹映在宣纸上'
  assert.deepEqual(stylePromptMetadataForSave(CUSTOM_STYLE_VALUE, desc), {
    style_prompt_zh: desc,
    style_prompt_en: desc,
  })
})

test('custom without prompt does not write literal custom', () => {
  assert.deepEqual(stylePromptMetadataForSave(CUSTOM_STYLE_VALUE), {
    style_prompt_zh: '',
    style_prompt_en: '',
  })
  assert.deepEqual(stylePromptMetadataForSave(CUSTOM_STYLE_VALUE, '  '), {
    style_prompt_zh: '',
    style_prompt_en: '',
  })
})

test('unknown legacy string still mirrors zh/en', () => {
  assert.deepEqual(stylePromptMetadataForSave('古风仙侠'), {
    style_prompt_zh: '古风仙侠',
    style_prompt_en: '古风仙侠',
  })
})

test('getStyleLabel covers custom and presets', () => {
  assert.equal(getStyleLabel('realistic'), '写实')
  assert.equal(getStyleLabel(CUSTOM_STYLE_VALUE), '自定义')
  assert.equal(getStyleLabel('2d gufeng'), '2D 古风')
  assert.equal(getStyleLabel('unknown-x'), 'unknown-x')
})

test('findStyleOption does not treat custom as preset', () => {
  assert.equal(findStyleOption(CUSTOM_STYLE_VALUE), null)
})

test('getStylePrompt helpers do not return literal custom', () => {
  assert.equal(getStylePromptEn(CUSTOM_STYLE_VALUE), undefined)
  assert.equal(getStylePromptZh(CUSTOM_STYLE_VALUE), undefined)
})

test('style picker only offers the two production styles', () => {
  const options = generationStyleOptions.flatMap((g) => g.options)
  assert.deepEqual(options.map((o) => o.label), ['真人电影感网剧', '3D卡通电影'])
  assert.deepEqual(options.map((o) => o.value), ['live_action_cinematic', '3d_cartoon_film'])
  assert.equal(featuredStyleOptions.length, 2)
})

test('featured styles have complete, distinct prompts and recommended workflows', () => {
  for (const opt of featuredStyleOptions) {
    assert.ok(opt.prompt.length > 40)
    assert.ok(opt.promptEn.length > 100)
    const rec = getStyleRecommendedWorkflows(opt.value)
    assert.ok(rec)
    for (const key of ['character', 'scene', 'prop', 'storyboardImage', 'storyboardVideo']) {
      assert.ok(rec[key], `missing ${key} recommendation for ${opt.value}`)
    }
  }
  assert.ok(featuredStyleOptions[0].prompt.includes('照片级写实'))
  assert.ok(featuredStyleOptions[1].prompt.includes('3D卡通'))
  assert.notEqual(featuredStyleOptions[0].promptEn, featuredStyleOptions[1].promptEn)
})

test('edited prompts can be saved and restored separately from preset defaults', () => {
  const edited = stylePromptMetadataForSave('live_action_cinematic', '', {
    style_prompt_zh: '  项目专属中文提示词  ',
    style_prompt_en: '  project specific cinematic prompt  ',
  })
  assert.deepEqual(edited, {
    style_prompt_zh: '项目专属中文提示词',
    style_prompt_en: 'project specific cinematic prompt',
  })
  const loaded = resolveStylePromptsFromDrama('live_action_cinematic', edited)
  assert.equal(loaded.zh, '项目专属中文提示词')
  assert.equal(loaded.en, 'project specific cinematic prompt')

  const defaults = getStyleDefaultPrompts('live_action_cinematic')
  assert.ok(defaults.zh.includes('照片级写实'))
  assert.ok(defaults.en.includes('live-action film look'))
  const fallback = resolveStylePromptsFromDrama('live_action_cinematic', {})
  assert.deepEqual(fallback, defaults)
})

test('style prompts stay content-neutral so props and scenes do not get human subjects', () => {
  for (const opt of featuredStyleOptions) {
    const text = `${opt.prompt}\n${opt.promptEn}`
    assert.equal(/(人物|角色|人脸|人脸|面部|眼睛|皮肤|毛发|人像|human face|people|person|character|eyes|skin|hair)/i.test(text), false, `${opt.value} contains content-specific human wording`)
  }
})

test('the first flawed auto prompts are upgraded, but custom edits are preserved', () => {
  for (const opt of featuredStyleOptions) {
    const v1 = legacyAutoStylePromptsV1[opt.value]
    const upgraded = resolveStylePromptsFromDrama(opt.value, { style_prompt_zh: v1.zh, style_prompt_en: v1.en })
    assert.deepEqual(upgraded, { zh: opt.prompt, en: opt.promptEn })
    const custom = resolveStylePromptsFromDrama(opt.value, {
      style_prompt_zh: `我的自定义：${v1.zh}`,
      style_prompt_en: 'my custom style prompt',
    })
    assert.equal(custom.zh, `我的自定义：${v1.zh}`)
    assert.equal(custom.en, 'my custom style prompt')
  }
})
