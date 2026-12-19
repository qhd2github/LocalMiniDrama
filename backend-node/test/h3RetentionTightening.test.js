const test = require('node:test');
const assert = require('node:assert/strict');
const h3 = require('../src/services/h3UniversalPrompt');

test('H3 环境不被降级；未出现在正文里的道具仍可保持共同参考，但不能写成画面内主体', () => {
  const text = [
    '画面风格和类型: 卡通化3D动画电影风格, 电影风格, 高清画质',
    '生成一个由以下1个分镜组成的视频。',
    '环境参考 @图片2。',
    '@图片1 是上一镜画面，仅作布局参考。',
    '分镜1： 4秒: 近景，@图片3 被钟声震住。无对白。',
    '音效：钟声',
    '配乐：无配乐',
  ].join('\n');
  const out = h3.toH3PromptJson(text, {
    refCount: 4,
    refRoles: ['bridge', 'environment', 'character', 'prop'],
    refNames: ['上一镜画面', '范氏旧宅', '老贼', '青铜大钟'],
  });
  assert.equal(out.ok, true, out.error);
  const json = JSON.parse(out.promptJson);
  assert.match(json.subject_definitions, /If screen-left\/right positions in the shot text conflict with this frame/);
  assert.match(json.subject_definitions, /do not copy stylized golden glow, aura, lens flare or particle effects/);
  assert.match(json.subject_definitions, /The environment must stay visible as the background of every shot, including the final frame/);
  assert.match(json.subject_definitions, /never fade it to white or black/);
  assert.match(json.retention_analysis, /<Subject 2> \(always present as the background\): fully_preserved/);
  assert.match(json.retention_analysis, /<Subject 4> \(not referenced in the shot text\): weak_reference/);
  assert.match(json.detailed_description, /must stay visible behind the action for the entire clip, including the final frame/);
});

test('H3 明确画外的参考不渲染、不改变画面站位', () => {
  const text = [
    '画面风格和类型: 卡通化3D动画电影风格, 电影风格, 高清画质',
    '生成一个由以下1个分镜组成的视频。',
    '环境参考 @图片2。',
    '分镜1： 4秒: 近景，@图片3 被钟声震住，朝画外的老贼方向看去。无对白。',
    '音效：钟声',
    '配乐：无配乐',
  ].join('\n');
  const out = h3.toH3PromptJson(text, {
    refCount: 4,
    refRoles: ['bridge', 'environment', 'character', 'prop'],
    refNames: ['上一镜画面', '范氏旧宅', '老贼', '青铜大钟'],
    offscreenIndexes: [3],
  });
  assert.equal(out.ok, true, out.error);
  const json = JSON.parse(out.promptJson);
  assert.match(json.subject_definitions, /<Picture 4> is an OFF-SCREEN reference \(青铜大钟\)/);
  assert.match(json.retention_analysis, /<Picture 4> \(off-screen, not visible in this shot\): weak_reference/);
  assert.match(json.summary, /Reference pictures labelled OFF-SCREEN are not visible in this shot/);
  assert.match(json.detailed_description, /Keep the following off-screen references completely out of the frame in this shot: 青铜大钟/);
});
