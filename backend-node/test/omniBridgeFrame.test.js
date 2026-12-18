'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { buildUniversalSegmentUserPromptBundle } = require('../src/services/universalSegmentPromptBundle');

const SB = {
  id: 10, episode_id: 3, storyboard_number: 2, scene_id: 7,
  title: '出门', description: '', location: '院子', time: '夜',
  action: '他跨出门槛', dialogue: '', narration: '', result: '', atmosphere: '',
  layout_description: '', image_prompt: '', polished_prompt: '', video_prompt: '',
  universal_segment_text: '',
  shot_type: '中景', angle: '左侧过肩 平视', angle_h: 'left', angle_v: 'eye_level', angle_s: 'medium',
  movement: 'tracking', lighting_style: 'night', depth_of_field: 'medium',
  characters: '[{"id": 5, "name": "刘钦"}]', local_path: null, duration: 5,
  segment_index: 0, segment_title: '出门', first_frame_image_id: 99, link_tail_prev: 1,
  allow_multi_beat: 0,
};

/** 只实现这次用到的 SQL 的极简假 DB */
function makeDb({ bridgeUrl = 'media/images/tailframe_1.jpg', metadata = null, creationMode = undefined, allowMultiBeat = false } = {}) {
  const sb = {
    ...SB,
    ...(creationMode ? { creation_mode: creationMode } : {}),
    allow_multi_beat: allowMultiBeat ? 1 : 0,
  };
  const handler = (sql) => {
    if (/FROM storyboards WHERE id = \?/.test(sql)) return { get: () => sb };
    if (/FROM storyboards WHERE episode_id = \? AND storyboard_number < \?/.test(sql)) {
      return { get: () => ({ action: '上前一步', location: '院子', time: '夜', universal_segment_text: '' }) };
    }
    if (/SELECT drama_id FROM episodes/.test(sql)) return { get: () => ({ drama_id: 1 }) };
    if (/FROM dramas WHERE id = \?/.test(sql)) return { get: () => ({ title: '剧', genre: '古装', style: '', metadata }) };
    if (/FROM image_generations WHERE id = \?/.test(sql)) {
      return { get: () => (bridgeUrl ? { id: 99, image_url: null, local_path: bridgeUrl } : null) };
    }
    if (/FROM scenes WHERE id = \?/.test(sql)) {
      return { get: () => ({ location: '院子', time: '夜', prompt: '', image_url: '/static/scene.jpg', local_path: null }) };
    }
    if (/FROM characters WHERE id = \?/.test(sql)) return { get: () => ({ name: '刘钦', local_path: '/static/c.jpg', image_url: null }) };
    if (/FROM characters WHERE drama_id/.test(sql)) return { all: () => [] };
    if (/FROM storyboard_characters/.test(sql)) return { all: () => [] };
    if (/FROM storyboard_props/.test(sql)) return { all: () => [] };
    if (/SELECT id, storyboard_number, segment_index, segment_title FROM storyboards/.test(sql)) {
      return { all: () => [{ id: 10, storyboard_number: 2, segment_index: 0, segment_title: '出门' }] };
    }
    if (/SELECT storyboard_number, title, description, action, dialogue, narration, shot_type, movement, atmosphere/.test(sql)) {
      return { get: () => null };
    }
    if (/SELECT action, location, time, universal_segment_text/.test(sql)) return { get: () => null };
    if (/SELECT action, location, time FROM storyboards/.test(sql)) return { get: () => null };
    if (/SELECT script_content, title FROM episodes/.test(sql)) return { get: () => ({ script_content: '剧本', title: '第一集' }) };
    return { get: () => null, all: () => [] };
  };
  return { prepare: (sql) => handler(sql) };
}

test('全能参考槽位：上一镜画面排最前，其余槽位顺延', () => {
  const out = buildUniversalSegmentUserPromptBundle(makeDb(), 10, {}, {});
  assert.equal(out.ok, true, out.message);
  const map = out.userPrompt.split('\n').filter((l) => /^@图片\d+ = /.test(l));
  // 上一镜画面排最前（ref2va 里 Picture 1 权重最高，也不会被 max_reference_images 截断）
  assert.deepEqual(map, [
    '@图片1 = 上一镜画面「布局参考（优先成片末帧，没有成片时取上一镜分镜图）」',
    '@图片2 = 场景「院子」',
    '@图片3 = 角色「刘钦」',
  ]);
  // 规则里点明这张图只是布局/站位/光影参考，不是硬首帧
  assert.match(out.userPrompt, /「上一镜画面」参考图（@图片1）只作布局、站位、光影与机位侧参考/);
  assert.match(out.userPrompt, /不是本镜的硬首帧/);
  // LINE3 必须按真实槽位讲布局参考，不能再说 @图片1 是环境
  assert.match(out.userPrompt, /@图片1 是上一镜画面，仅作布局参考/);
  assert.match(out.userPrompt, /环境、光影与陈设定性参考 @图片2/);
  assert.match(out.userPrompt, /人物外貌与动作从 @图片3 起/);
  assert.match(out.userPrompt, /BRIDGE_FRAME_OVERRIDE/);
  assert.match(out.userPrompt, /REQUIRED_REFERENCE_SLOTS/);
  assert.match(out.userPrompt, /@图片1 是实际交接画面/);
});

test('全能参考槽位：开关开启但还没提取参考图时仍保留槽位（保证 @图片N 不漂移）', () => {
  const out = buildUniversalSegmentUserPromptBundle(makeDb({ bridgeUrl: null }), 10, {}, {});
  assert.equal(out.ok, true, out.message);
  const map = out.userPrompt.split('\n').filter((l) => /^@图片\d+ = /.test(l));
  assert.equal(map.length, 3, '上一镜画面 + 场景 + 角色');
  assert.match(map[0], /^@图片1 = 上一镜画面/);
});

test('全能文案不再注入服装台账；改为「外貌/服装只认参考图」的硬规则', () => {
  const out = buildUniversalSegmentUserPromptBundle(makeDb(), 10, {}, {});
  assert.equal(out.ok, true, out.message);
  assert.doesNotMatch(out.userPrompt, /CHARACTER_WARDROBE/, '不应再有服装台账');
  assert.doesNotMatch(out.userPrompt, /造型\/服装:/, '不应再逐字抄角色造型');
  assert.match(out.userPrompt, /APPEARANCE_AND_COSTUME_RULE/);
  assert.match(out.userPrompt, /禁止写人物外貌、发型、服装/);
  assert.match(out.userPrompt, /只由参考图 @图片N 决定/);
});

test('参考上一分镜画面关闭：上一镜画面不再占 @图片1（提示词里不许引用）', () => {
  const SB_OFF = { ...SB, link_tail_prev: 0 };
  const base = makeDb();
  const dbOff = { prepare: (sql) => (/FROM storyboards WHERE id = \?/.test(sql) ? { get: () => SB_OFF } : base.prepare(sql)) };
  const out = buildUniversalSegmentUserPromptBundle(dbOff, 10, {}, {});
  assert.equal(out.ok, true, out.message);
  const map = out.userPrompt.split('\n').filter((l) => /^@图片\d+ = /.test(l));
  assert.deepEqual(map, [
    '@图片1 = 场景「院子」',
    '@图片2 = 角色「刘钦」',
  ], '关闭后槽位应从场景开始');
  assert.match(out.userPrompt, /未启用「参考上一分镜画面」/);
});

test('项目开启全能分镜模式但该镜未开启多拍：仍强制单拍，并注入目标视频画幅', () => {
  const metadata = JSON.stringify({
    aspect_ratio: '16:9',
    video_aspect_ratio: '9:16',
    storyboard_universal_omni: true,
  });
  const out = buildUniversalSegmentUserPromptBundle(makeDb({ metadata, creationMode: 'universal' }), 10, {}, {});
  assert.equal(out.ok, true, out.message);
  assert.equal(out.multiBeatAllowed, false);
  assert.equal(out.targetVideoAspect, '9:16');
  assert.match(out.userPrompt, /SINGLE_SHOT_OUTPUT/);
  assert.doesNotMatch(out.userPrompt, /MULTI_BEAT_OUTPUT/);
  assert.match(out.userPrompt, /M: 固定为 1/);
  assert.match(out.userPrompt, /TARGET_VIDEO_ASPECT: 9:16/);
  assert.match(out.line3Required, /每个子分镜保持单一连续画面/);
  assert.doesNotMatch(out.line3Required, /CHARACTER_IMAGE_BINDING/);
});

test('开启本镜 allow_multi_beat 后才允许按内容多拍', () => {
  const out = buildUniversalSegmentUserPromptBundle(makeDb({ creationMode: 'universal' }), 10, {}, {});
  assert.equal(out.ok, true, out.message);
  assert.equal(out.multiBeatAllowed, false);
  assert.match(out.userPrompt, /SINGLE_SHOT_OUTPUT/);
  assert.doesNotMatch(out.userPrompt, /MULTI_BEAT_OUTPUT/);

  const allowed = buildUniversalSegmentUserPromptBundle(
    makeDb({ creationMode: 'universal', allowMultiBeat: true }),
    10,
    {},
    {}
  );
  assert.equal(allowed.ok, true, allowed.message);
  assert.equal(allowed.multiBeatAllowed, true);
  assert.doesNotMatch(allowed.userPrompt, /SINGLE_SHOT_OUTPUT/);
  assert.match(allowed.userPrompt, /MULTI_BEAT_OUTPUT/);
});

test('layout 标注画外的角色不进入 REQUIRED_REFERENCE_SLOTS，并单独列出 OFFSCREEN_REFERENCES', () => {
  const base = makeDb();
  const sbOffscreen = { ...SB, layout_description: '刘钦在画外左前方。画面中只有院子。' };
  const dbOffscreen = {
    prepare: (sql) => (/FROM storyboards WHERE id = \?/.test(sql)
      ? { get: () => sbOffscreen }
      : base.prepare(sql)),
  };
  const out = buildUniversalSegmentUserPromptBundle(dbOffscreen, 10, {}, {});
  assert.equal(out.ok, true, out.message);
  assert.deepEqual(out.offscreenSlotTags, ['@图片3']);
  assert.doesNotMatch(out.userPrompt, /角色（必须出现在某个「分镜k」正文中）: @图片3/);
  assert.match(out.userPrompt, /OFFSCREEN_REFERENCES[\s\S]*@图片3 = 角色「刘钦」/);
});
