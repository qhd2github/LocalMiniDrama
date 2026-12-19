'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  hasChinese,
  needsEnglishForModel,
} = require('../src/services/promptLanguageService');

test('detects Chinese content prompts', () => {
  assert.equal(hasChinese('一口青铜大钟，纯色背景'), true);
  assert.equal(hasChinese('an ancient bronze bell, studio background'), false);
});

test('SDXL-family workflows need English, Chinese-native workflows do not', () => {
  for (const m of ['juggernaut-xl-prop', 'juggernaut-xl-scene', 'juggernaut-xl-t2i', 'sdxl-base']) {
    assert.equal(needsEnglishForModel(m), true, m);
  }
  for (const m of ['T01-Krea2文生图超强写实质感', 'C01-文生图-Zimage基础版', 'A03-H3-文生图']) {
    assert.equal(needsEnglishForModel(m), false, m);
  }
});
