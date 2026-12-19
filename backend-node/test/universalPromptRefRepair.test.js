const test = require('node:test');
const assert = require('node:assert/strict');
const { getOffscreenSlotTags, repairRequiredUniversalReferences } = require('../src/utils/universalPromptRefRepair');

const SLOTS = [
  { num: 1, tag: '@图片1', kind: '衔接首帧', summary: '上一镜画面' },
  { num: 2, tag: '@图片2', kind: '场景', summary: '范氏旧宅' },
  { num: 3, tag: '@图片3', kind: '角色', summary: '老贼' },
  { num: 4, tag: '@图片4', kind: '道具', summary: '青铜大钟' },
  { num: 5, tag: '@图片5', kind: '道具', summary: '小锤子' },
];

function makeText(shotLine) {
  return [
    '画面风格和类型: 卡通化3D动画电影风格',
    '生成一个由以下1个分镜组成的视频。',
    '环境参考 @图片2。',
    shotLine,
    '音效：钟声',
    '配乐：无配乐',
  ].join('\n');
}

test('漏写的小锤子 @图片5 会补进分镜正文，而不是静默丢失', () => {
  const input = makeText('分镜1： 4秒: 近景，@图片3 被钟声震住，右侧 @图片4 大钟仍在震颤。无对白。');
  const out = repairRequiredUniversalReferences(input, SLOTS);
  assert.ok(out.text.includes('画面中保持 @图片5 小锤子'));
  assert.equal(out.added.length, 1);
  assert.equal(out.added[0].tag, '@图片5');
  assert.match(out.text, /分镜1：[\s\S]*@图片5 小锤子/);
});

test('已经引用全部必需槽位时不改文本、不重复追加', () => {
  const input = makeText('分镜1： 4秒: @图片3 手持 @图片5，右侧 @图片4，背景 @图片2。无对白。');
  const out = repairRequiredUniversalReferences(input, SLOTS);
  assert.equal(out.text, input);
  assert.equal(out.added.length, 0);
});

test('环境槽位缺失时补“环境背景持续保持”', () => {
  const input = [
    '画面风格和类型: 卡通化3D动画电影风格',
    '生成一个由以下1个分镜组成的视频。',
    '分镜1： 4秒: @图片3 站在 @图片4 旁。无对白。',
  ].join('\n');
  const out = repairRequiredUniversalReferences(input, SLOTS);
  assert.match(out.text, /环境背景持续保持 @图片2 范氏旧宅/);
});

test('多分镜时补到最后一个分镜行，保持分区结构', () => {
  const input = makeText('分镜1： 2秒: @图片3 看 @图片4。\n分镜2： 2秒: @图片3 转身。无对白。');
  const out = repairRequiredUniversalReferences(input, SLOTS);
  const lines = out.text.split('\n');
  const shotLines = lines.filter((l) => /^\s*分镜\s*\d+/.test(l));
  assert.equal(shotLines.length, 2);
  assert.match(shotLines[1], /@图片5 小锤子/);
  assert.doesNotMatch(shotLines[0], /@图片5 小锤子/);
});

test('没有分镜行时不强行拼接，标记为不可修复', () => {
  const input = '画面风格和类型: 卡通化3D动画电影风格\n环境 @图片2';
  const out = repairRequiredUniversalReferences(input, SLOTS);
  assert.equal(out.unrepairable, true);
  assert.equal(out.text, input);
});

test('layout 里明确画外的角色/道具不会被强制写进分镜正文', () => {
  const layout = '巡逻兵肩背位于前景右侧，邻居甲位于中景左中，邻居乙位于侧后；画面中只有邻居甲、邻居乙与巡逻兵。老贼在画外左前方。道具状态：青铜大钟与小锤子均在画外老贼手中。尺度：青铜大钟高约1.9米。';
  const tags = getOffscreenSlotTags(layout, SLOTS);
  assert.deepEqual(Array.from(tags).sort(), ['@图片3', '@图片4', '@图片5']);
  const input = makeText('分镜1： 4秒: 近景，邻居甲问巡逻兵。无对白。');
  const out = repairRequiredUniversalReferences(input, SLOTS, { offscreenTags: tags });
  assert.doesNotMatch(out.text, /画面中保持 @图片3 老贼/);
  assert.doesNotMatch(out.text, /画面中保持 @图片4 青铜大钟/);
  assert.doesNotMatch(out.text, /画面中保持 @图片5 小锤子/);
});

test('只露肩线一角属于部分入画，不能当成完全画外', () => {
  const layout = '老贼在画面右侧；巡逻兵在画外右侧，仅以肩线一角留在画面右边缘。';
  const slots = [...SLOTS, { num: 6, tag: '@图片6', kind: '角色', summary: '巡逻兵' }];
  const tags = getOffscreenSlotTags(layout, slots);
  assert.equal(tags.has('@图片6'), false);
  assert.equal(tags.has('@图片3'), false);
});

test('被画外物体当作位置参照的人不算画外', () => {
  const layout = '老贼位于画面中。道具状态：青铜大钟在画外老贼身后。';
  const tags = getOffscreenSlotTags(layout, SLOTS);
  assert.equal(tags.has('@图片3'), false, '老贼在画面中，只是被钟当作位置参照');
  assert.equal(tags.has('@图片4'), true, '青铜大钟在画外');
});
