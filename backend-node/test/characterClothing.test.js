'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { clothingToEnglish, clauseToEnglish } = require('../src/utils/clothingEn');
const { extractAgeInfo, resolveCharacterClothing } = require('../src/services/characterLibraryService');

test('服装翻译：「穿厚实棉袄」→ padded cotton jacket（曾经完全提不出服装导致出裸图）', () => {
  const r = clothingToEnglish('穿厚实棉袄');
  assert.equal(r.matched, true);
  assert.match(r.en, /padded cotton jacket/);
});

test('服装翻译：颜色跟着对应片段走', () => {
  assert.match(clothingToEnglish('身穿剪裁考究的深色西装，内搭素色衬衫').en, /dark suit/);
  assert.match(clothingToEnglish('身穿剪裁考究的深色西装，内搭素色衬衫').en, /off-white shirt/);
});

test('服装翻译：襁褓 / 婴儿包裹', () => {
  assert.match(clothingToEnglish('被柔软的棉布襁褓完整包裹，只露出头部').en, /swaddling blanket/);
});

test('服装翻译：无法识别时兜底，绝不返回空串', () => {
  const r = clothingToEnglish('说不清的衣服');
  assert.equal(r.matched, false);
  assert.ok(r.en.length > 10);
  assert.match(r.en, /clothes/);
});

test('服装翻译：空输入也有兜底', () => {
  assert.match(clothingToEnglish('').en, /clothes/);
  assert.equal(clauseToEnglish('完全无关的描述'), '');
});

test('年龄解析：中文数字 / 区间 / 婴儿', () => {
  assert.deepEqual(extractAgeInfo('男性，约四五岁'), { age: 5, stage: 'child' });
  assert.deepEqual(extractAgeInfo('少年，约十四五岁'), { age: 14, stage: 'teen' });
  assert.deepEqual(extractAgeInfo('女性，约三十岁上下'), { age: 30, stage: 'adult' });
  assert.deepEqual(extractAgeInfo('老人，七十岁'), { age: 70, stage: 'elderly' });
  assert.deepEqual(extractAgeInfo('十八岁'), { age: 18, stage: 'adult' });
  assert.deepEqual(extractAgeInfo('男性，初生婴儿'), { age: 0, stage: 'infant' });
  assert.equal(extractAgeInfo('面容清秀'), null);
});

test('服装兜底：polished_prompt 的「服装：」行', () => {
  assert.equal(resolveCharacterClothing('面容清秀', '【基础设定】\n服装：深蓝色粗布长裙\n').source, 'polished_prompt');
});

test('服装兜底：什么都不写也不能返回空（否则出裸图）', () => {
  const r = resolveCharacterClothing('面容清秀', '');
  assert.equal(r.source, 'generic_fallback');
  assert.match(r.text, /便装/);
});
