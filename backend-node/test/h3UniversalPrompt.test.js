'use strict';

const test = require('node:test');
const assert = require('node:assert');
const h3 = require('../src/services/h3UniversalPrompt');

const UNIVERSAL_NO_DIALOGUE = `画面风格和类型: 真人写实
生成一个由以下1个分镜组成的视频。
环境参考 @图片1。
分镜1： 4秒: 他撕开标着"旧物"的纸箱，纸板"咔"地裂开。无对白。`;

test('无对白时：装饰性引号被去掉，不会被当成台词念出来', () => {
  const out = h3.toH3PromptJson(UNIVERSAL_NO_DIALOGUE, { refCount: 2, refRoles: ['environment', 'character'] });
  assert.ok(out.ok);
  const json = JSON.parse(out.promptJson);
  assert.match(json.detailed_description, /标着旧物的纸箱/);
  assert.match(json.detailed_description, /纸板咔地裂开/);
  assert.doesNotMatch(json.detailed_description, /["“]旧物["”]/);
  assert.doesNotMatch(json.detailed_description, /["“]咔["”]/);
  // 没有 <d> 台词标签
  assert.equal((json.detailed_description.match(/<d>/g) || []).length, 0);
});

test('无对白时：必须补上「不要人声」的音频约束', () => {
  const out = h3.toH3PromptJson(UNIVERSAL_NO_DIALOGUE, { refCount: 2 });
  const json = JSON.parse(out.promptJson);
  assert.ok(json.overall_soundscape, 'overall_soundscape 不应为空');
  // 官方规范：无对白空镜在 overall_soundscape 里写 No voices
  assert.match(json.overall_soundscape, /No voices/);
});

test('真台词：引号保留，音频约束改成「只保留台词」', () => {
  const text = `画面风格和类型: 真人写实
生成一个由以下1个分镜组成的视频。
环境参考 @图片1。
分镜1： 5秒: 镜头推近他的脸，他低声说："这结构……天才！"`;
  const out = h3.toH3PromptJson(text, { refCount: 2 });
  const json = JSON.parse(out.promptJson);
  assert.match(json.detailed_description, /<d>\[Chinese\] 这结构……天才！<\/d>/);
  assert.match(json.overall_soundscape, /Only the listed dialogue is voiced/);
});

test('stripDecorativeQuotes：短引号去掉，说话人引号保留', () => {
  assert.equal(h3.stripDecorativeQuotes('标着"旧物"的纸箱'), '标着旧物的纸箱');
  assert.equal(h3.stripDecorativeQuotes('扬手"啪"地砸下去'), '扬手啪地砸下去');
  assert.equal(h3.stripDecorativeQuotes('他吼道："滚出去！"'), '他吼道："滚出去！"');
  assert.equal(h3.stripDecorativeQuotes('台词："你来了。"'), '台词："你来了。"');
});

test('有「音效」行时沿用用户音效，不覆盖成默认值', () => {
  const text = `画面风格和类型: 真人写实
生成一个由以下1个分镜组成的视频。
分镜1： 4秒: 他推门进来，脚步很重。无对白。
音效：木门轴吱呀一声，皮鞋踏在木地板上`;
  const out = h3.toH3PromptJson(text, { refCount: 1 });
  const json = JSON.parse(out.promptJson);
  assert.match(json.overall_soundscape, /木门轴吱呀/);
});
