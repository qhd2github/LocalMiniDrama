const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const h3 = require('../src/services/h3UniversalPrompt');

describe('h3UniversalPrompt（全能文案 → H3 JSON）', () => {
  it('@图片N 映射为 <Picture N>，并生成主体定义', () => {
    const out = h3.toH3PromptJson('画面中 @图片1 是旧公寓客厅，@图片2 是林薇', { refCount: 2 });
    assert.equal(out.ok, true);
    const json = JSON.parse(out.promptJson);
    assert.match(json.detailed_description, /<Picture 1>/);
    assert.match(json.detailed_description, /<Picture 2>/);
    assert.doesNotMatch(json.detailed_description, /@图片/);
    assert.equal(json.subject_definitions.length, 2);
    assert.match(json.subject_definitions[0], /environment/);
    assert.match(json.subject_definitions[1], /person/);
    assert.ok(json.retention_analysis.length === 2);
  });

  it('@图片N 超出参考图数量时直接报错（不生成）', () => {
    const out = h3.toH3PromptJson('@图片1 场景，@图片3 铅笔', { refCount: 2 });
    assert.equal(out.ok, false);
    assert.match(out.error, /@图片3/);
    assert.match(out.error, /只有 2 张参考图/);
    assert.equal(out.maxIndex, 3);
    assert.equal(out.refCount, 2);
  });

  it('extractRefIndexes 提取去重升序的 @图片N', () => {
    assert.deepEqual(h3.extractRefIndexes('@图片2 与 @图片1、@图片2'), [1, 2]);
    assert.deepEqual(h3.extractRefIndexes('没有引用'), []);
  });

  it('分镜行累加时间轴并转换为 [Shot N] At 00:0X.000', () => {
    const text = [
      '主题：林薇在旧公寓里画设计稿',
      '分镜1：3秒：中景，林薇坐在地上画画，@图片1 是房间，@图片2 是林薇',
      '分镜2：5秒：特写，铅笔在纸上移动',
    ].join('\n');
    const out = h3.toH3PromptJson(text, { refCount: 2 });
    const json = JSON.parse(out.promptJson);
    // 时间码是该镜头的起始时间：Shot1 从 0 开始，Shot2 从 3s 开始
    assert.match(json.detailed_description, /\[Shot 1\] At 00:00\.000/);
    assert.match(json.detailed_description, /\[Shot 2\] At 00:03\.000/);
    assert.equal(json.summary, '林薇在旧公寓里画设计稿');
    assert.equal(out.shots, 2);
  });

  it('台词转换为 <d>[Chinese] …</d>，音效单独抽取', () => {
    const text = [
      '分镜1：4秒：近景，她抬头看镜头，台词：“别怕，已经没事了。”',
      '音效：屋外雨声与铅笔摩擦纸面的沙沙声',
    ].join('\n');
    const out = h3.toH3PromptJson(text, { refCount: 1 });
    const json = JSON.parse(out.promptJson);
    assert.match(json.detailed_description, /<d>\[Chinese\] 别怕，已经没事了。<\/d>/);
    assert.match(json.overall_soundscape, /雨声/);
    assert.equal(json.non_diegetic_music, 'N/A');
  });

  it('支持中文数字镜号与 [Shot N] 写法', () => {
    const a = h3.toH3PromptJson('分镜二：2秒：她转身', { refCount: 1 });
    assert.match(JSON.parse(a.promptJson).detailed_description, /\[Shot 2\] At 00:00\.000/);
    const b = h3.toH3PromptJson('[Shot 3] At 00:05.000, 她看向窗外', { refCount: 1 });
    assert.match(JSON.parse(b.promptJson).detailed_description, /\[Shot 3\] At 00:05\.000/);
  });

  it('空文案返回错误', () => {
    const out = h3.toH3PromptJson('   ', { refCount: 1 });
    assert.equal(out.ok, false);
  });

  it('timecode 格式化', () => {
    assert.equal(h3.timecode(3), '00:03.000');
    assert.equal(h3.timecode(65.5), '01:05.500');
  });
});
