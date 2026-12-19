const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { h3FlavorOf, clearStaleRefSlots } = require('../src/services/videoClient');

// 回归：镜头3（衔接镜）被切到 U22 后，hybrid 模型的 unet 名同时含 fl2va / ref2va，
// 旧代码按字符串先匹配 fl2va → 只绑首/尾帧，女主的参考图被整个丢掉。
const HYBRID_U22 = {
  workflow: {
    331: {
      class_type: 'ZealmanH3ModelLoader',
      inputs: { unet_name: 'minimax/minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors' },
    },
    265: { class_type: 'MiniMaxH3ReferenceToVideo', inputs: { 'ref_images.ref_image_0': ['332', 0] } },
    332: {
      class_type: 'ZealmanH3PickReferenceMedia',
      inputs: { ref_image_0: 'a.png', ref_image_1: '123549196.jpg', ref_image_2: '9b03b4e5.jpg', ref_video_0: '' },
    },
  },
};

// 真正的首尾帧工作流（U02 系列）：MiniMaxH3ImageToVideo 的 first_frame/last_frame 被接线
const FL2VA_U02 = {
  workflow: {
    150: { class_type: 'ZealmanH3ModelLoader', inputs: { unet_name: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors' } },
    104: {
      class_type: 'MiniMaxH3ImageToVideo',
      inputs: { first_frame: ['151', 0], last_frame: ['151', 1], prompt: ['151', 18] },
    },
  },
};

const WAN = {
  workflow: {
    10: { class_type: 'CLIPTextEncode', inputs: { text: 'x' } },
    43: { class_type: 'RandomNoise', inputs: { noise_seed: 1 } },
  },
};

describe('h3 工作流族别判定', () => {
  it('hybrid（unet 名含 fl2va+ref2va）判为 ref2va，不能丢参考图', () => {
    assert.equal(h3FlavorOf(HYBRID_U22), 'ref2va');
  });

  it('真首尾帧工作流（接了 first_frame/last_frame）才判 fl2va', () => {
    assert.equal(h3FlavorOf(FL2VA_U02), 'fl2va');
  });

  it('非 H3 工作流返回空', () => {
    assert.equal(h3FlavorOf(WAN), '');
    assert.equal(h3FlavorOf(null), '');
  });
});

describe('上一镜画面（布局参考只用多图参考）', () => {
  it('roles 首位是 bridge 时，Picture 1 写成布局参考而不是场景/人物', () => {
    const h3 = require('../src/services/h3UniversalPrompt');
    const r = h3.toH3PromptJson('@图片2 站在门口，@图片3 抬头看她。', {
      refCount: 3,
      refRoles: ['bridge', 'environment', 'character'],
      refNames: ['', '堂屋', '樊娴都'],
      durationSec: 8,
    });
    assert.equal(r.ok, true);
    const j = JSON.parse(r.promptJson);
    assert.match(j.subject_definitions, /<Picture 1> is the previous shot's layout reference/);
    assert.match(j.subject_definitions, /use it as the PRIMARY continuity reference/);
    assert.doesNotMatch(j.subject_definitions, /START exactly from it/);
    assert.match(j.subject_definitions, /<Subject 2> is the environment\/location in <Picture 2>/);
    assert.match(j.subject_definitions, /<Subject 3> is the person in <Picture 3>/);
    assert.ok(!/<Subject 1>/.test(j.subject_definitions), '末帧不能被定义成 Subject 1');
    assert.match(j.summary, /<Picture 1> as the layout reference/);
    assert.match(j.retention_analysis, /<Picture 1> \(layout reference\): fully_preserved/);
  });

  it('没有 bridge 角色时保持原来的 Subject 1 = 场景', () => {
    const h3 = require('../src/services/h3UniversalPrompt');
    const r = h3.toH3PromptJson('@图片1 里没有人的空镜。', {
      refCount: 2,
      refRoles: ['environment', 'character'],
      refNames: ['堂屋', '樊娴都'],
      durationSec: 8,
    });
    const j = JSON.parse(r.promptJson);
    assert.match(j.subject_definitions, /<Subject 1> is the environment/);
    assert.ok(!/previous shot's layout reference/.test(j.subject_definitions));
  });

  it('H3 最终正文不再重复「上一镜画面」中文元指令，布局约束只留在 subject_definitions', () => {
    const h3 = require('../src/services/h3UniversalPrompt');
    const text = [
      '画面风格和类型: 真人写实',
      '生成一个由以下1个分镜组成的视频。',
      '@图片1 是上一镜画面，仅作布局参考（优先取上一镜成片末帧，没有成片时取上一镜分镜图）：参考它的场景陈设、光影方向、机位侧与人物站位，不要复刻这一帧，也不要把它当人物外貌参考，本镜可以重新起幅，但空间与站位要接得上。环境、光影与陈设定性参考 @图片2。每个子分镜保持单一连续画面，不得分屏或复刻参考图拼图。',
      '分镜1： 5秒: 镜头缓推，@图片3 看向门口。无对白。',
    ].join('\n');
    const out = h3.toH3PromptJson(text, {
      refCount: 3,
      refRoles: ['bridge', 'environment', 'character'],
      refNames: ['', '堂屋', '阴丽华'],
      durationSec: 5,
    });
    assert.equal(out.ok, true, out.error);
    const j = JSON.parse(out.promptJson);
    assert.doesNotMatch(j.detailed_description, /是上一镜画面|仅作布局参考/);
    assert.match(j.detailed_description, /Use <Picture 2> only for the location/);
    assert.match(j.subject_definitions, /<Picture 1> is the previous shot's layout reference/);
  });

  it('旧文案里的「上一镜视频的最后一帧」硬衔接元指令也不会进入 H3 最终正文', () => {
    const h3 = require('../src/services/h3UniversalPrompt');
    const text = [
      '画面风格和类型: 真人写实',
      '生成一个由以下1个分镜组成的视频。',
      '@图片1 是上一镜视频的最后一帧：本镜起幅必须与它同景别。环境、光影与陈设定性参考 @图片2。每个子分镜保持单一连续画面。',
      '分镜1： 5秒: 镜头缓推，@图片3 看向门口。无对白。',
    ].join('\n');
    const out = h3.toH3PromptJson(text, {
      refCount: 3,
      refRoles: ['bridge', 'environment', 'character'],
      refNames: ['', '堂屋', '阴丽华'],
      durationSec: 5,
    });
    assert.equal(out.ok, true, out.error);
    const j = JSON.parse(out.promptJson);
    assert.doesNotMatch(j.detailed_description, /是上一镜视频的最后一帧|起幅必须与它/);
    assert.match(j.subject_definitions, /<Picture 1> is the previous shot's layout reference/);
  });
});

describe('清空模板残留的参考槽位', () => {
  it('只保留已绑定的槽位，残留示例文件名清空', () => {
    const pick = JSON.parse(JSON.stringify(HYBRID_U22.workflow[332].inputs));
    const cleared = clearStaleRefSlots(pick, { images: 1, videos: 0 });
    assert.deepEqual(cleared.sort(), ['ref_image_1', 'ref_image_2']);
    assert.equal(pick.ref_image_0, 'a.png');
    assert.equal(pick.ref_image_1, '');
    assert.equal(pick.ref_image_2, '');
  });

  it('外观锚点会写进 Subject 定义（三视图脸部太小，必须靠文字锁）', () => {
    const h3 = require('../src/services/h3UniversalPrompt');
    const r = h3.toH3PromptJson('@图片2 坐在炭盆旁。', {
      refCount: 2,
      refRoles: ['environment', 'character'],
      refNames: ['堂屋', '刘钦'],
      refAppearance: ['', '中年男子，约四十岁上下，髁角已有几缕灰白，蓄短须'],
      durationSec: 8,
    });
    const j = JSON.parse(r.promptJson);
    assert.match(j.subject_definitions, /Required physical traits.*四十岁.*灰白/);
    assert.match(j.subject_definitions, /<Subject 2> is the person in <Picture 2> \(刘钦\)/);
  });

  it('上一镜画面仍声明「以角色参考图为准」，不继承上一镜的画错', () => {
    const h3 = require('../src/services/h3UniversalPrompt');
    const r = h3.toH3PromptJson('@图片2 抬头。', {
      refCount: 2,
      refRoles: ['bridge', 'character'],
      refNames: ['', '刘钦'],
      durationSec: 5,
    });
    const j = JSON.parse(r.promptJson);
    assert.match(j.subject_definitions, /the reference picture wins/);
  });

  it('同一角色多张参考图写成「同一个人的另一张」，不会画成两个人', () => {
    const h3 = require('../src/services/h3UniversalPrompt');
    const r = h3.toH3PromptJson('@图片2 抬头。', {
      refCount: 3,
      refRoles: ['character', 'character', 'prop'],
      refNames: ['刘钦', '刘钦', '小衣裳'],
      durationSec: 5,
    });
    const j = JSON.parse(r.promptJson);
    assert.match(j.subject_definitions, /<Picture 2> is another reference still of <Subject 1> \(刘钦\)/);
    assert.match(j.summary, /SAME person, never additional characters/);
    assert.equal((j.retention_analysis.match(/<Subject 2>/g) || []).length, 0, '重复参考图不应单独占一个 Subject 行');
  });

  it('句末提到道具时不能把台词挂到道具上（旁白化）', () => {
    const h3 = require('../src/services/h3UniversalPrompt');
    const text = '分镜1：5秒: @图片2 不抬头，针尖在膝上 @图片4 前襟处进进出出，语气不软地说："你懂什么。"';
    const r = h3.toH3PromptJson(text, {
      refCount: 4,
      refRoles: ['environment', 'character', 'character', 'prop'],
      refNames: ['堂屋', '樊娴都', '刘钦', '小衣裳'],
      durationSec: 5,
    });
    const j = JSON.parse(r.promptJson);
    assert.match(j.detailed_description, /<Subject 2> \(S1\) says/);
    assert.ok(!/<Subject 4> \(S1\) says/.test(j.detailed_description), '道具不能当说话人');
  });

  it('空槽位不算清空，未绑定的参考视频同样清掉', () => {
    const pick = { ref_image_0: 'a.png', ref_image_1: '', ref_video_0: 'sample.mp4', ref_video_1: '' };
    const cleared = clearStaleRefSlots(pick, { images: 1, videos: 0 });
    assert.deepEqual(cleared, ['ref_video_0']);
    assert.equal(pick.ref_video_0, '');
  });
});
