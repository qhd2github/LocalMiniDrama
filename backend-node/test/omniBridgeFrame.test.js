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
};

/** 只实现这次用到的 SQL 的极简假 DB */
function makeDb({ bridgeUrl = 'media/images/tailframe_1.jpg' } = {}) {
  const handler = (sql) => {
    if (/FROM storyboards WHERE id = \?/.test(sql)) return { get: () => SB };
    if (/SELECT drama_id FROM episodes/.test(sql)) return { get: () => ({ drama_id: 1 }) };
    if (/FROM dramas WHERE id = \?/.test(sql)) return { get: () => ({ title: '剧', genre: '古装', style: '', metadata: null }) };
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

test('全能参考槽位：衔接首帧排最前，其余槽位顺延', () => {
  const out = buildUniversalSegmentUserPromptBundle(makeDb(), 10, {}, {});
  assert.equal(out.ok, true, out.message);
  const map = out.userPrompt.split('\n').filter((l) => /^@图片\d+ = /.test(l));
  // 衔接首帧排最前（ref2va 里 Picture 1 权重最高，也不会被 max_reference_images 截断）
  assert.deepEqual(map, [
    '@图片1 = 衔接首帧「上一镜视频末帧（仅用于起幅衔接）」',
    '@图片2 = 场景「院子」',
    '@图片3 = 角色「刘钦」',
  ]);
  // 规则里点明这张图只是起幅衔接，不许复刻构图
  assert.match(out.userPrompt, /「衔接首帧」参考图（@图片1）= 上一镜视频的最后一帧/);
  assert.match(out.userPrompt, /第一条子分镜必须写成「从上一镜结尾的画面接续」/);
  // LINE3 必须按真实槽位讲接续，不能再说 @图片1 是环境
  assert.match(out.userPrompt, /@图片1 是上一镜视频的最后一帧：本镜起幅必须与它\*\*同景别、同构图、同取景范围/);
  assert.match(out.userPrompt, /环境、光影与陈设定性参考 @图片2/);
  assert.match(out.userPrompt, /人物外貌与动作从 @图片3 起/);
});

test('全能参考槽位：没有衔接首帧时不多出槽位', () => {
  const out = buildUniversalSegmentUserPromptBundle(makeDb({ bridgeUrl: null }), 10, {}, {});
  assert.equal(out.ok, true, out.message);
  const map = out.userPrompt.split('\n').filter((l) => /^@图片\d+ = /.test(l));
  assert.equal(map.length, 2, '只有场景 + 角色');
  assert.doesNotMatch(map.join('\n'), /衔接首帧/);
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

test('尾帧衔接开关关闭：上一镜末帧不再占 @图片1（提示词里不许引用）', () => {
  const SB_OFF = { ...SB, link_tail_prev: 0 };
  const base = makeDb();
  const dbOff = { prepare: (sql) => (/FROM storyboards WHERE id = \?/.test(sql) ? { get: () => SB_OFF } : base.prepare(sql)) };
  const out = buildUniversalSegmentUserPromptBundle(dbOff, 10, {}, {});
  assert.equal(out.ok, true, out.message);
  const map = out.userPrompt.split('\n').filter((l) => /^@图片\d+ = /.test(l));
  assert.deepEqual(map, [
    '@图片1 = 场景「院子」',
    '@图片2 = 角色「刘钦」',
  ], '关闭尾帧衔接后槽位应从场景开始');
  assert.match(out.userPrompt, /未启用尾帧衔接/);
});
