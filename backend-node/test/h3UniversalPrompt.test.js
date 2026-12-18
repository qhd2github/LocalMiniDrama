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

test('音效/配乐写在正文同一行句尾也会被拆出，不进分镜正文', () => {
  const text = '卡通化3D动画电影风格，高清画质。全片一个连续定镜，他砸钟，钟声炸响。无对白。音效：沉重钟声，瓦片噼啪。配乐：低音弦乐一记闷响后收住。';
  const out = h3.toH3PromptJson(text, { refCount: 2, refRoles: ['environment', 'character'] });
  assert.equal(out.ok, true, out.error);
  const json = JSON.parse(out.promptJson);
  assert.doesNotMatch(json.detailed_description, /音效：|配乐：/);
  assert.match(json.overall_soundscape, /沉重钟声/);
  assert.match(json.non_diegetic_music, /低音弦乐/);
});

test('「配乐：无配乐」写成 N/A，而不是把中文占位发给 H3', () => {
  const text = [
    '画面风格和类型: 真人写实',
    '生成一个由以下1个分镜组成的视频。',
    '分镜1： 4秒: 他推门进来。无对白。',
    '音效：木门轴吱呀一声',
    '配乐：无配乐',
  ].join('\n');
  const json = JSON.parse(h3.toH3PromptJson(text, { refCount: 1 }).promptJson);
  assert.equal(json.non_diegetic_music, 'N/A');
});

test('环境参考图里的道具与独立道具参考冲突时，以道具参考图为准', () => {
  const text = [
    '画面风格和类型: 卡通化3D动画电影风格',
    '生成一个由以下1个分镜组成的视频。',
    '环境参考 @图片1，道具参考 @图片2。',
    '分镜1： 4秒: @图片2 的大钟立在院中。无对白。',
  ].join('\n');
  const out = h3.toH3PromptJson(text, {
    refCount: 2,
    refRoles: ['environment', 'prop'],
    refNames: ['范家破院', '青铜大钟'],
  });
  assert.equal(out.ok, true, out.error);
  const json = JSON.parse(out.promptJson);
  assert.match(json.subject_definitions, /NOT the source for movable props that have their own reference pictures/);
  assert.match(json.retention_analysis, /props with their own reference pictures keep their own references/);
  assert.match(json.summary, /that prop reference wins for its shape, material and colour/);
});

test('分镜时间（夜）会注入 H3，避免第二拍从夜变成白天', () => {
  const text = [
    '画面风格和类型: 卡通化3D动画电影风格',
    '生成一个由以下1个分镜组成的视频。',
    '环境参考 @图片1，人物参考 @图片2。',
    '分镜1： 4秒: @图片2 在院中发抖。无对白。',
  ].join('\n');
  const out = h3.toH3PromptJson(text, {
    refCount: 2,
    refRoles: ['environment', 'character'],
    refNames: ['范家破院', '阿溜'],
    timeOfDay: '夜',
  });
  assert.equal(out.ok, true, out.error);
  const json = JSON.parse(out.promptJson);
  assert.match(json.subject_definitions, /night under cold moonlight/);
  assert.match(json.summary, /night under cold moonlight/);
  assert.match(json.detailed_description, /night under cold moonlight/);
  const base = h3.toH3FieldsPrompt(text, { mode: 'T2VA', durationSec: 4, pictureCount: 2, timeOfDay: '夜' });
  assert.match(base.prompt, /night under cold moonlight/);
});

test('多拍文案：H3 按每个镜头单位保持连续画面，不再写成整段单镜头', () => {
  const text = [
    '画面风格和类型: 真人写实',
    '生成一个由以下2个分镜组成的视频。',
    '环境、光影与陈设定性参考 @图片1。人物外貌与动作从 @图片2 起，以对应人物参考图为准。每个子分镜保持单一连续画面，不得分屏或复刻参考图拼图。',
    '分镜1： 3秒: 镜头缓推，@图片2 推门进来。无对白。',
    '分镜2： 4秒: 镜头停在草堆前。无对白。',
  ].join('\n');
  const out = h3.toH3PromptJson(text, {
    refCount: 2,
    refRoles: ['environment', 'character'],
    refNames: ['柴房', '阴丽华'],
  });
  assert.equal(out.ok, true, out.error);
  assert.equal(out.shots, 2);
  const json = JSON.parse(out.promptJson);
  assert.match(json.detailed_description, /Each shot is one continuous single-frame shot/);
  assert.doesNotMatch(json.detailed_description, /Deliver one continuous single-frame shot/);
  assert.doesNotMatch(json.detailed_description, /每个子分镜保持单一连续画面/);
  // 人物绑定元指令与 subject_definitions 重复，不进入 H3 最终提示词；
  // 但它前面的场景用途句必须保留（不能被整段误删）。
  assert.match(json.detailed_description, /Use <Picture 1> only for the location, lighting and set dressing\./);
  assert.doesNotMatch(json.detailed_description, /人物外貌与动作从|以对应人物参考图为准/);
  assert.match(json.subject_definitions, /<Subject 2> is the person in <Picture 2>/);

  const fields = h3.toH3FieldsPrompt(text, { mode: 'T2VA', durationSec: 7, pictureCount: 2 });
  assert.doesNotMatch(fields.prompt, /人物外貌与动作从|以对应人物参考图为准/);
  assert.match(fields.prompt, /Use <Picture 1> only for the location, lighting and set dressing\./);
});

test('旧文案里的内部绑定字段名不会原样留给视频模型', () => {
  const text = [
    '画面风格和类型: 真人写实',
    '生成一个由以下1个分镜组成的视频。',
    '人物外貌与动作从 @图片1 起按 CHARACTER_IMAGE_BINDING 对应。须单镜头完整连续画面。',
    '分镜1： 4秒: 镜头缓推，她看向门口。无对白。',
  ].join('\n');
  const out = h3.toH3PromptJson(text, { refCount: 1, refRoles: ['character'], refNames: ['阴丽华'] });
  assert.equal(out.ok, true, out.error);
  const json = JSON.parse(out.promptJson);
  assert.doesNotMatch(json.detailed_description, /CHARACTER_IMAGE_BINDING/);
  assert.doesNotMatch(json.detailed_description, /人物外貌与动作从|以对应人物参考图为准/);
  assert.match(json.subject_definitions, /<Subject 1> is the person in <Picture 1>/);
});
