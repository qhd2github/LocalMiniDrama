'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { buildPrompt } = require('../src/services/comfyuiWorkflow');
const h3 = require('../src/services/h3UniversalPrompt');

test('reference_videos 可以作为可绑定字段注入 ref_video_N', () => {
  const parsed = {
    workflow: {
      174: { class_type: 'ZealmanH3PickReferenceMedia', inputs: { ref_video_0: '', ref_video_1: '' } },
      136: { class_type: 'MiniMaxH3ReferenceToVideo', inputs: {} },
    },
    bindings: {
      reference_videos: [
        { node: '174', input: 'ref_video_0' },
        { node: '174', input: 'ref_video_1' },
      ],
    },
    defaults: {},
  };
  const r = buildPrompt(parsed, { reference_videos: ['prev_shot.mp4', 'other.mp4'] });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.prompt['174'].inputs.ref_video_0, 'prev_shot.mp4');
  assert.equal(r.prompt['174'].inputs.ref_video_1, 'other.mp4');
});

test('参考视频没绑定时不影响其它字段', () => {
  const parsed = {
    workflow: { 1: { class_type: 'X', inputs: { text: '' } } },
    bindings: { positive: { node: '1', input: 'text' } },
    defaults: {},
  };
  const r = buildPrompt(parsed, { positive: 'hello', reference_videos: ['a.mp4'] });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.prompt['1'].inputs.text, 'hello');
});

test('有参考视频时 H3 提示词要求「沿用参考视频的布景/道具/光线，并从结尾继续」', () => {
  const text = '画面风格和类型: 古装\n分镜1： 5秒: 他跨进门内。无对白。';
  const opts = { refCount: 2, refRoles: ['environment', 'character'], durationSec: 5, refNames: ['院子', '刘钦'] };
  const withVideo = JSON.parse(h3.toH3PromptJson(text, { ...opts, hasRefVideo: true }).promptJson);
  assert.match(withVideo.summary, /keep its set, props, lighting, costumes and subject identity/);
  assert.match(withVideo.summary, /continue from its final moment/);

  const without = JSON.parse(h3.toH3PromptJson(text, opts).promptJson);
  assert.doesNotMatch(without.summary, /reference video shows what happened/);
});
