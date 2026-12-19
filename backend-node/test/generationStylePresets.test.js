const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveStylePreset, upgradeLegacyAutoStylePrompts } = require('../src/constants/generationStylePresets');

const EXTRA = [
  'live_action_cinematic',
  '3d_cartoon_film',
  '2d gufeng',
  'xianxia 3d',
  'gufeng 3d',
  'neo chinese guochao',
  'neo gufeng',
  'urban romance comic',
  'korean romance webtoon',
];

for (const value of EXTRA) {
  test(`resolves ${value}`, () => {
    const p = resolveStylePreset(value);
    assert.ok(p, `missing preset ${value}`);
    assert.ok(p.zh.length > 10);
    assert.ok(p.en.length > 10);
  });
}

test('custom is not a preset', () => {
  assert.equal(resolveStylePreset('custom'), null);
});

test('two production styles keep their own Chinese and English prompts', () => {
  const live = resolveStylePreset('live_action_cinematic');
  const cartoon = resolveStylePreset('3d_cartoon_film');
  assert.ok(live.zh.includes('照片级写实'));
  assert.ok(live.en.includes('live-action film look'));
  assert.ok(cartoon.zh.includes('3D卡通'));
  assert.ok(cartoon.en.includes('3D cartoon'));
  assert.notEqual(live.en, cartoon.en);
});

test('style prompts contain no human-subject words that could pollute prop/scene prompts', () => {
  for (const value of ['live_action_cinematic', '3d_cartoon_film']) {
    const p = resolveStylePreset(value);
    assert.equal(/人物|角色|人脸|面部|眼睛|皮肤|毛发|人像|human face|people|person|character|eyes|skin|hair/i.test(`${p.zh}\n${p.en}`), false);
  }
});

test('upgrades only the exact first-version auto prompts and keeps custom edits', () => {
  const oldZh = '真人电影感网剧，真人实拍，现实主义的电影表演，自然真实的人物面部、皮肤纹理、发丝与衣料细节，克制细腻的面部微表情，真实可信的场景与服化道，有叙事动机的自然光与实用光源，电影级明暗层次与柔和高光，浅景深，35mm/50mm电影镜头，细腻胶片颗粒，低饱和高级电影调色，真实镜头光学质感，自然运动模糊，高清影视级画质';
  const oldEn = 'live-action cinematic web series, photorealistic live-action footage, grounded realistic film performances, real human faces with natural skin texture and subtle micro-expressions, detailed hair and authentic fabric, believable production design, motivated natural and practical lighting, rich cinematic tonal range with soft highlights and deep shadow detail, shallow depth of field, 35mm and 50mm cinema lenses, fine film grain, restrained low-saturation cinematic color grade, authentic lens optics, natural motion blur, high-definition cinema image quality';
  const upgraded = upgradeLegacyAutoStylePrompts('live_action_cinematic', oldZh, oldEn);
  assert.deepEqual(upgraded, resolveStylePreset('live_action_cinematic'));
  const custom = upgradeLegacyAutoStylePrompts('live_action_cinematic', `自定义 ${oldZh}`, 'custom style');
  assert.deepEqual(custom, { zh: `自定义 ${oldZh}`, en: 'custom style' });
});
