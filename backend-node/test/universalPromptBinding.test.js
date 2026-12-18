'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  validateUniversalPromptText,
  slotsToSnapshot,
} = require('../src/services/universalPromptBinding');
const { repairH3SubjectRefs } = require('../src/services/videoClient');
const svc = require('../src/services/episodeStoryboardService');
const h3 = require('../src/services/h3UniversalPrompt');

const slots344 = [
  { num: 1, tag: '@图片1', kind: '场景', summary: '阴家·柴房', refKey: 'scene:36' },
  { num: 2, tag: '@图片2', kind: '角色', summary: '柳氏', refKey: 'character:drama:38' },
  { num: 3, tag: '@图片3', kind: '角色', summary: '阴丽华', refKey: 'character:drama:36' },
];

test('绑定校验：正常的 @图片N（含 @图片N + 对应人名）通过', () => {
  const text = [
    '画面风格和类型: 真人写实, 电影风格, 高清画质',
    '生成一个由以下1个分镜组成的视频。',
    '环境、光影与陈设定性参考 @图片1。人物外貌与动作从 @图片2 起按 CHARACTER_IMAGE_BINDING 对应。须单镜头完整连续画面。',
    '分镜1： 4秒: 越过 @图片3 的肩线望向 @图片2 的柳氏，@图片2 抬眼，气息破碎。无对白。',
  ].join('\n');
  const out = validateUniversalPromptText(slots344, text, slotsToSnapshot(slots344));
  assert.equal(out.ok, true, out.errors.join('；'));
});

test('绑定校验：有参考槽位但文案没有任何 @图片N（复制丢 chip）会被拦下', () => {
  const text = [
    '画面风格和类型: 真人写实, 电影风格, 高清画质',
    '生成一个由以下1个分镜组成的视频。',
    '人物外貌与动作从  起按 CHARACTER_IMAGE_BINDING 对应。须单镜头完整连续画面。',
    '分镜1： 4秒: 镜头缓推，她看向门口。无对白。',
  ].join('\n');
  const out = validateUniversalPromptText(slots344, text, null);
  assert.equal(out.ok, false);
  assert.ok(out.errors.some((e) => /没有引用任何 @图片N/.test(e)), out.errors.join('；'));
});

test('绑定校验：同一 @图片N 被写成另一角色 / 人物起始图号错误会被拦下', () => {
  const text = [
    '画面风格和类型: 真人写实, 电影风格, 高清画质',
    '生成一个由以下1个分镜组成的视频。',
    '人物外貌与动作从 @图片1 起按 CHARACTER_IMAGE_BINDING 对应。须单镜头完整连续画面。',
    '分镜1： 4秒: 越过 @图片2 阴丽华的肩线望向柳氏，@图片2 的嗓音沙哑发颤："你……要杀我？"',
  ].join('\n');
  const out = validateUniversalPromptText(slots344, text, null);
  assert.equal(out.ok, false);
  assert.ok(out.errors.some((e) => /人物从 @图片1 起/.test(e)), out.errors.join('；'));
  assert.ok(out.errors.some((e) => /@图片2 是角色「柳氏」.*阴丽华/.test(e)), out.errors.join('；'));
});

test('绑定校验：场景槽位被当成人物使用会被拦下（第 5 镜的整段错位）', () => {
  const slots345 = [
    { num: 1, tag: '@图片1', kind: '场景', summary: '阴家·柴房', refKey: 'scene:36' },
    { num: 2, tag: '@图片2', kind: '角色', summary: '阴丽华', refKey: 'character:drama:36' },
    { num: 3, tag: '@图片3', kind: '角色', summary: '柳氏', refKey: 'character:drama:38' },
    { num: 4, tag: '@图片4', kind: '道具', summary: '麻绳', refKey: 'prop:44' },
    { num: 5, tag: '@图片5', kind: '道具', summary: '灯笼', refKey: 'prop:46' },
  ];
  const text = [
    '人物外貌与动作从 @图片1 起按 CHARACTER_IMAGE_BINDING 对应。须单镜头完整连续画面。',
    '分镜1： 5秒: @图片1 阴丽华把灯笼搁在泥地上，双手探向 @图片2 柳氏的手腕，绳结松开。无对白。',
  ].join('\n');
  const out = validateUniversalPromptText(slots345, text, null);
  assert.equal(out.ok, false);
  assert.ok(out.errors.some((e) => /@图片1 是场景.*阴丽华/.test(e)), out.errors.join('；'));
  assert.ok(out.errors.some((e) => /@图片2 是角色「阴丽华」.*柳氏/.test(e)), out.errors.join('；'));
});

test('绑定校验：生成提示词后参考槽位被改动（快照不一致）会被拦下', () => {
  const saved = slotsToSnapshot(slots344);
  const reordered = [slots344[0], slots344[2], slots344[1]];
  const text = '人物外貌与动作从 @图片2 起按 CHARACTER_IMAGE_BINDING 对应。\n分镜1： 4秒: @图片2 的柳氏看向镜头。';
  const out = validateUniversalPromptText(reordered, text, saved);
  assert.equal(out.ok, false);
  assert.ok(out.errors.some((e) => /参考槽位已变化/.test(e)), out.errors.join('；'));
});

test('绑定校验：上一镜画面槽位只改摘要（布局参考）时兼容旧快照，不误报槽位变化', () => {
  const oldSlots = [
    { num: 1, tag: '@图片1', kind: '衔接首帧', summary: '上一镜视频末帧（仅用于起幅衔接）', refKey: 'bridge' },
    { num: 2, tag: '@图片2', kind: '角色', summary: '阴丽华', refKey: 'character:drama:36' },
  ];
  const newSlots = [
    { num: 1, tag: '@图片1', kind: '衔接首帧', summary: '布局参考（优先成片末帧，没有成片时取上一镜分镜图）', refKey: 'bridge' },
    { num: 2, tag: '@图片2', kind: '角色', summary: '阴丽华', refKey: 'character:drama:36' },
  ];
  const saved = slotsToSnapshot(oldSlots);
  const text = [
    '画面风格和类型: 真人写实',
    '生成一个由以下1个分镜组成的视频。',
    '@图片1 是上一镜画面，仅作布局参考：优先取上一镜成片末帧，没有成片时取上一镜分镜图。人物外貌与动作从 @图片2 起，以对应人物参考图为准。',
    '分镜1： 4秒: @图片2 看向门口。无对白。',
  ].join('\n');
  const out = validateUniversalPromptText(newSlots, text, saved);
  assert.equal(out.ok, true, out.errors.join('；'));
});

test('英文化修复：未授权的 <Subject N> from <Picture M> 回退为 <Picture M>，合法说话人标签保留', () => {
  const draft = [
    'The camera holds a static shot.',
    '[Shot 1] <Picture 2> 阴丽华 stands by the door; <Picture 3> 柳氏 sits on the straw.',
  ].join('\n');
  const bad = '[Shot 1] <Subject 1> from <Picture 2> stands by the door; <Subject 2> from <Picture 3> sits on the straw.';
  const fixed = repairH3SubjectRefs(draft, bad);
  assert.equal(fixed.repaired, 2);
  assert.deepEqual(fixed.bad, []);
  assert.match(fixed.body, /^\[Shot 1\] <Picture 2> stands by the door; <Picture 3> sits on the straw\.$/);

  const draftWithSpeaker = '[Shot 1] <Picture 2> 柳氏 says: "你……要杀我？"';
  const good = '[Shot 1] <Subject 2> (S1) says: <d>[Chinese] 你……要杀我？</d>';
  // 草稿里没有说话人标签 → 这次新增是未授权的，必须标记失败
  const check = repairH3SubjectRefs(draftWithSpeaker, good);
  assert.deepEqual(check.bad, ['2']);

  const draftWithSpeaker2 = '[Shot 1] <Picture 2> 柳氏 <Subject 2> (S1) says: "你……要杀我？"';
  const check2 = repairH3SubjectRefs(draftWithSpeaker2, good);
  assert.deepEqual(check2.bad, []);
  assert.match(check2.body, /<Subject 2> \(S1\)/);
});

test('分镜入库保留 universal_segment_text 的换行，H3 转换仍能识别镜头', () => {
  const text = [
    '画面风格和类型: 超写实摄影风格, 电影风格, 高清画质',
    '生成一个由以下1个分镜组成的视频。',
    '环境、光影与陈设定性参考 @图片1。人物外貌与动作从 @图片2 起按 CHARACTER_IMAGE_BINDING 对应。须单镜头完整连续画面。',
    '分镜1： 5秒: 镜头缓推，@图片2 的阴丽华走到门前停下，抬眼看向镜头。无对白。',
    '音效：脚步轻响，木门轻晃',
    '配乐：无配乐',
  ].join('\n');
  const d = svc.deriveStoryboardFieldsFromAi(
    {
      shot_number: 1,
      title: '门前停步',
      shot_type: '中景',
      movement: 'push',
      action: '走到门前停下',
      result: '停住',
      duration: 5,
      characters: [],
      universal_segment_text: text,
    },
    '写实',
    '16:9',
    { universalOmni: true }
  );
  assert.match(d.universalSegmentText, /\n/, '入库字段必须保留多行格式');
  const out = h3.toH3PromptJson(d.universalSegmentText, {
    refCount: 2,
    refRoles: ['environment', 'character'],
    refNames: ['柴房', '阴丽华'],
    durationSec: 5,
  });
  assert.ok(out.ok, out.error);
  assert.equal(out.shots, 1);
  const json = JSON.parse(out.promptJson);
  assert.match(json.detailed_description, /走到门前停下/);
  assert.match(json.overall_soundscape, /脚步轻响/);
});

test('模型漏写 universal_segment_text 时，兜底文案使用多行段落格式且可被 H3 解析', () => {
  const d = svc.deriveStoryboardFieldsFromAi(
    {
      shot_number: 1,
      title: '门前停步',
      shot_type: '中景',
      movement: 'push',
      action: '阴丽华走到门前停下',
      result: '她停在门口',
      duration: 5,
      characters: [],
    },
    '写实',
    '16:9',
    { universalOmni: true }
  );
  assert.match(d.universalSegmentText, /^画面风格和类型:/);
  assert.match(d.universalSegmentText, /\n生成一个由以下\d+个分镜组成的视频。\n/);
  assert.doesNotMatch(d.universalSegmentText, /@人物\d/, '不能退回已废弃的 @人物N 单行格式');
  const out = h3.toH3PromptJson(d.universalSegmentText, {
    refCount: 2,
    refRoles: ['environment', 'character'],
    refNames: ['柴房', '阴丽华'],
    durationSec: 5,
  });
  assert.ok(out.ok, out.error);
  assert.ok(out.shots >= 1);
});
