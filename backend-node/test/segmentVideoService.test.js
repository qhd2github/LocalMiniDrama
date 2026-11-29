'use strict';

const test = require('node:test');
const assert = require('node:assert');
const segmentVideoService = require('../src/services/segmentVideoService');

const SAMPLE = `画面风格和类型: 真人写实, 电影风格, 高清画质
生成一个由以下3个分镜组成的视频。
环境、光影与陈设定性参考 @图片1。须单镜头完整连续画面。
分镜1： 5秒: 镜头贴地起幅，@图片2 的林薇把草图砸在桌面。无对白。
分镜2： 5秒: 镜头推近至 @图片3 的张明，他把草图撕开。无对白。
分镜3： 5秒: 镜头缓拉，掠过纸片落到 @图片2 身上。无对白。`;

test('解析 universal_segment_text 的多幕结构', () => {
  const { beats, styleLine, envLine } = segmentVideoService.parseUniversalBeats(SAMPLE);
  assert.equal(beats.length, 3);
  assert.deepEqual(beats.map((b) => b.index), [1, 2, 3]);
  assert.deepEqual(beats.map((b) => b.seconds), [5, 5, 5]);
  assert.match(beats[1].text, /撕开/);
  assert.match(styleLine, /真人写实/);
  assert.match(envLine, /@图片1/);
  // 「生成一个由以下N个分镜组成的视频」不应混进环境行
  assert.doesNotMatch(envLine, /^生成一个由/);
});

test('非分镜文本解析为空（不该被当成多幕）', () => {
  const out = segmentVideoService.parseUniversalBeats('一个男人在街角抽烟，霓虹闪烁。');
  assert.equal(out.beats.length, 0);
});

test('单幕提示词：只做一件事 + 禁止段内切镜 + 首/末幕约束', () => {
  const { beats, styleLine, envLine } = segmentVideoService.parseUniversalBeats(SAMPLE);

  const first = segmentVideoService.buildBeatPrompt({ styleLine, envLine, beat: beats[0], index: 1, total: 3 });
  assert.match(first, /生成一个单镜头、5 秒的视频（第 1\/3 幕）/);
  assert.match(first, /只完成上面这一个主要动作/);
  assert.match(first, /不要在本镜头内切换场景或人物/);
  assert.match(first, /收束要求/); // 非末幕要收势
  assert.doesNotMatch(first, /接续要求/); // 首幕不需要承接

  const middle = segmentVideoService.buildBeatPrompt({ styleLine, envLine, beat: beats[1], index: 2, total: 3 });
  assert.match(middle, /接续要求/);
  assert.match(middle, /收束要求/);

  const last = segmentVideoService.buildBeatPrompt({ styleLine, envLine, beat: beats[2], index: 3, total: 3 });
  assert.match(last, /这是本段最后一幕/);
  assert.doesNotMatch(last, /便于下一镜头接上/);
});

test('单幕提示词：丢掉「生成一个由以下N个分镜组成的视频」这类整段说明', () => {
  const { beats, styleLine, envLine } = segmentVideoService.parseUniversalBeats(SAMPLE);
  const prompt = segmentVideoService.buildBeatPrompt({ styleLine, envLine, beat: beats[0], index: 1, total: 3 });
  assert.doesNotMatch(prompt, /生成一个由以下/);
});

test('时长按内容分配：台词/描写越多越久，且总和等于分镜时长', () => {
  const beats = [
    { index: 1, seconds: 5, text: '镜头缓推，她抬头。无对白。' },
    { index: 2, seconds: 5, text: '他皱眉，低声说："这结构……这比例……天才！这是谁画的？"' },
  ];
  // 注意：总时长 / 幕数 == 单幕上限时（这里是 5s），只能均分，所以用 9 秒来验证"按内容分配"
  const out = segmentVideoService.allocateBeatDurations(beats, 9);
  assert.equal(out.length, 2);
  const sum = out.reduce((a, b) => a + b.seconds, 0);
  assert.ok(Math.abs(sum - 9) < 0.6, `时长合计应≈9s，实际 ${sum}`);
  assert.ok(out[1].seconds > out[0].seconds, '台词多的那段应该更长');
});

test('估算：5 秒装不下 100+ 字（按 12 字/秒）', () => {
  const long = '这是一段非常长的镜头描写'.repeat(10); // 120 字
  const est = segmentVideoService.estimateBeatSeconds(long);
  assert.ok(est >= 8, `120 字应估 ≥8 秒，实际 ${est}`);
  const short = '她抬头看了他一眼。';
  assert.equal(segmentVideoService.estimateBeatSeconds(short), 2);
});

test('拆段：超长正文被拆成多段，且不再保留「单镜头连续画幅；」套话', () => {
  const text = '单镜头连续画幅、无分屏拼图；' + '她走进房间，把包放在桌上，转身拉开窗帘，午后阳光铺满地板，灰尘在光柱里翻涌，她抬手挡了一下眼睛。'.repeat(2);
  const plan = segmentVideoService.planBeats([{ index: 1, seconds: 10, text }], 10);
  assert.ok(plan.beats.length >= 2, '超长正文应被拆成多段');
  assert.ok(plan.splitCount >= 1);
  plan.beats.forEach((b) => {
    assert.doesNotMatch(b.text, /^单镜头连续画/);
  });
  const sum = plan.beats.reduce((a, b) => a + b.seconds, 0);
  assert.ok(Math.abs(sum - 10) < 0.6, `拆分后时长合计应≈10s，实际 ${sum}`);
});

test('拆段不会产出 2 秒以下的碎片', () => {
  const text = '她站起来。走到窗边。回头看镜头。手在微微发抖。然后推开门走了出去。';
  const plan = segmentVideoService.planBeats([{ index: 1, seconds: 6, text }], 6);
  plan.beats.forEach((b) => assert.ok(b.seconds >= 2, `不应出现 ${b.seconds}s 的碎镜`));
});
