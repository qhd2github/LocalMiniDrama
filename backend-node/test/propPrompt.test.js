'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const propPrompt = require('../src/utils/propPrompt');
const promptI18n = require('../src/services/promptI18n');

const LEGACY = 'A single worn graphite drawing pencil, chipped paint, resting alone against a seamless matte neutral gray studio backdrop with no other objects, no people, no hands, no environment, true-to-life scale, hyperrealistic photography style, sharp focus.';

test('sanitizePropPrompt：剔除正向里的否定句', () => {
  const out = propPrompt.sanitizePropPrompt(LEGACY);
  assert.doesNotMatch(out, /\bno\b/i);
  assert.doesNotMatch(out, /without/i);
  // 正向约束保留
  assert.match(out, /single worn graphite/i);
  assert.match(out, /seamless matte neutral gray studio backdrop/i);
});

test('sanitizePropPrompt：中文否定片段也会被剔除', () => {
  const out = propPrompt.sanitizePropPrompt('一支磨损的铅笔，纯色无缝背景，无人物，无手，无桌面，拉丝金属质感');
  assert.doesNotMatch(out, /无人物|无手|无桌面/);
  assert.match(out, /拉丝金属质感/);
});

test('sanitizePropPrompt：空输入安全', () => {
  assert.equal(propPrompt.sanitizePropPrompt(''), '');
  assert.equal(propPrompt.sanitizePropPrompt(null), '');
});

test('hasStyleTokens：判断 prompt 是否已带画风', () => {
  assert.equal(propPrompt.hasStyleTokens(LEGACY), true);
  assert.equal(propPrompt.hasStyleTokens('a worn pencil on a plain background'), false);
});

test('mergePropNegative：默认负面词覆盖文字/人物/手/桌面/环境', () => {
  const neg = propPrompt.mergePropNegative('');
  for (const token of ['text', 'watermark', 'logo', 'people', 'hands', 'table surface', 'environment', 'multiple objects']) {
    assert.ok(neg.toLowerCase().includes(token), `缺少 ${token}`);
  }
});

test('mergePropNegative：用户负面词在前且不重复追加', () => {
  const merged = propPrompt.mergePropNegative('watermark, my custom token');
  assert.match(merged, /^watermark, my custom token/);
  assert.equal((merged.match(/watermark/gi) || []).length, 1);
  assert.ok(merged.includes('hands'));
});

test('道具润色提示词已改为正向-only（不再强制把 no people 写进正向）', () => {
  const zh = promptI18n.getPropPolishPrompt({ app: { language: 'zh' }, style: {} });
  const en = promptI18n.getPropPolishPrompt({ app: { language: 'en' }, style: {} });
  assert.match(zh, /全部使用正向描述/);
  assert.match(en, /全部使用正向描述/);
  assert.doesNotMatch(en, /必须.*no extra objects/i);
  assert.doesNotMatch(zh, /必须.*无人物、无手/);
});

test('道具润色提示词：3/4 俯视 + 占满画幅 + 尺寸要写明', () => {
  const zh = promptI18n.getPropPolishPrompt({ app: { language: 'zh' }, style: {} });
  const en = promptI18n.getPropPolishPrompt({ app: { language: 'en' }, style: {} });
  assert.match(zh, /3\/4 俯视角/);
  assert.match(zh, /70%–85%/);
  assert.match(zh, /尺寸词写清楚/);
  assert.doesNotMatch(zh, /严格次要环境元素/, '道具资产图不该把道具写成次要元素');
  assert.match(en, /three-quarter top-down view/i);
  assert.match(en, /filling most of the frame/i);
  assert.match(en, /palm-sized/i);
});

test('extractPropScale：把描述里的尺寸翻成可比较的短语', () => {
  assert.equal(propPrompt.extractPropScale('钥匙长约四寸'), 'about 13 cm');
  assert.equal(propPrompt.extractPropScale('襁褓呈约三尺见方'), 'about 100 cm');
  assert.equal(propPrompt.extractPropScale('掌心大小的玉佩'), 'palm-sized');
  assert.equal(propPrompt.extractPropScale('一把长度约一臂的剑'), 'about one arm long');
  assert.equal(propPrompt.extractPropScale('齐膝高的木箱'), 'about knee-high');
  assert.equal(propPrompt.extractPropScale('普通的铜镜'), '');
  assert.equal(propPrompt.extractPropScale(''), '');
  assert.equal(propPrompt.extractPropScale(null), '');
});
