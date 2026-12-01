const test = require('node:test');
const assert = require('node:assert/strict');

const h3 = require('../src/services/h3UniversalPrompt');

const SEGMENT = [
  '画面风格和类型: 真人写实, 电影风格, 高清画质, 中国历史古装剧风格',
  '生成一个由以下2个分镜组成的视频。',
  '环境、光影与陈设定性参考 @图片1。须单镜头连续画面。',
  '分镜1： 2秒: 起幅定在 @图片3 炭盆上，炭火泛着暗红。无对白。',
  '分镜2： 3秒: 横摇接至 @图片2 樊娴都身上，她低眉缝衣。@图片2 嗓音温和带笑："又缝。还早呢。"',
].join('\n');

test('Ref2VA：六段式顺序与引用标签', () => {
  const r = h3.toH3PromptJson(SEGMENT, {
    refCount: 3,
    refRoles: ['environment', 'character', 'prop'],
    refNames: ['堂屋', '樊娴都', '炭盆'],
    durationSec: 5,
  });
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'Ref2VA');
  const json = JSON.parse(r.promptJson);
  assert.deepEqual(Object.keys(json), [
    'subject_definitions',
    'summary',
    'retention_analysis',
    'detailed_description',
    'overall_soundscape',
    'non_diegetic_music',
  ]);
  // 道具不能被当成人物（老 bug）
  assert.match(json.subject_definitions, /<Subject 3> is the object in <Picture 3>/);
  assert.match(json.subject_definitions, /<Subject 2> is the person in <Picture 2>/);
  // summary 必须带任务类型前缀，且不再是风格标签
  assert.match(json.summary, /^\[reference generation\]/);
  assert.doesNotMatch(json.summary, /^画面风格和类型/);
  // 风格句在 [Shot 1] 之前
  const desc = json.detailed_description;
  assert.ok(desc.indexOf('The target video is in a') < desc.indexOf('[Shot 1]'));
  // 第一镜不带时间戳，第二镜带 MM:SS.mmm
  assert.match(desc, /\[Shot 1\] (?!At)/);
  assert.match(desc, /\[Shot 2\] At 00:02\.000,/);
  // 对白包 <d> 并带说话人 ID
  assert.match(desc, /<Subject 2> \(S1\) says[^<]*<d>\[Chinese\] 又缝。还早呢。<\/d>/);
  // 无配乐按官方写 N/A
  assert.equal(json.non_diegetic_music, 'N/A');
});

test('Ref2VA：有对白时 soundscape 不写 No voices；空镜写 No voices', () => {
  const withDialogue = JSON.parse(
    h3.toH3PromptJson(SEGMENT, { refCount: 3, refRoles: ['environment', 'character', 'prop'], durationSec: 5 }).promptJson
  );
  assert.doesNotMatch(withDialogue.overall_soundscape, /No voices/);
  const silent = JSON.parse(
    h3.toH3PromptJson('分镜1： 5秒: 她低头缝衣。无对白。', { refCount: 2, refRoles: ['environment', 'character'], durationSec: 5 })
      .promptJson
  );
  assert.match(silent.overall_soundscape, /No voices/);
});

test('Ref2VA：引用超出参考图数量时直接报错', () => {
  const r = h3.toH3PromptJson(SEGMENT, { refCount: 2, refRoles: ['environment', 'character'], durationSec: 5 });
  assert.equal(r.ok, false);
  assert.match(r.error, /@图片3/);
});

test('base 模式：I2VA 有对齐说明行，T2VA 没有', () => {
  const i2 = h3.toH3FieldsPrompt(SEGMENT, { mode: 'I2VA', durationSec: 5, pictureCount: 1 });
  assert.match(i2.prompt, /^For the target video, at 0\.00 seconds into the target video, <Picture 1> \(from \[Shot 1\]\) is fully referenced\./);
  assert.match(i2.prompt, /integrated_multimodal_description:/);
  assert.match(i2.prompt, /overall_soundscape:/);
  assert.match(i2.prompt, /non_diegetic_music: N\/A/);

  const t2 = h3.toH3FieldsPrompt(SEGMENT, { mode: 'T2VA', durationSec: 5 });
  assert.doesNotMatch(t2.prompt, /For the target video/);
  assert.match(t2.prompt, /^integrated_multimodal_description:/);
});

test('base 模式：FL2VA / L2VA 写出尾帧对应时间点（两位小数）', () => {
  const fl = h3.toH3FieldsPrompt(SEGMENT, { mode: 'FL2VA', durationSec: 8 });
  assert.match(fl.prompt, /Picture 2 \(from \[Shot 2\]\) aligns with the 8\.00-second mark/);
  const l2 = h3.toH3FieldsPrompt(SEGMENT, { mode: 'L2VA', durationSec: 6 });
  assert.match(l2.prompt, /<Picture 1> \(from \[Shot 2\]\) aligns with the 6\.00-second mark/);
});

test('h3ModeFor：按关键帧与参考图判定模式', () => {
  assert.equal(h3.h3ModeFor({ hasFirstFrame: true, hasLastFrame: false, refCount: 0 }), 'I2VA');
  assert.equal(h3.h3ModeFor({ hasFirstFrame: true, hasLastFrame: true, refCount: 0 }), 'FL2VA');
  assert.equal(h3.h3ModeFor({ hasFirstFrame: false, hasLastFrame: true, refCount: 0 }), 'L2VA');
  assert.equal(h3.h3ModeFor({ refCount: 0 }), 'T2VA');
  assert.equal(h3.h3ModeFor({ refCount: 3 }), 'Ref2VA');
});

test('运镜：中文运镜落成官方英语运镜句', () => {
  const r = h3.toH3FieldsPrompt('分镜1： 5秒: 横摇，她低头缝衣。无对白。', { mode: 'T2VA', durationSec: 5 });
  assert.match(r.prompt, /The camera pans horizontally at slow speed\./);
});

test('自由文本（无镜头行）也能生成 [Shot 1]', () => {
  const r = h3.toH3PromptJson('炭盆旁她低头缝衣，镜头缓缓推近。', {
    refCount: 1,
    refRoles: ['prop'],
    durationSec: 5,
  });
  assert.equal(r.ok, true);
  assert.match(JSON.parse(r.promptJson).detailed_description, /\[Shot 1\]/);
});

test('运镜：下沉/升高/跟随 也能落成官方英语句，方向不明确的甩镜不乱猜左右', () => {
  const r = h3.toH3FieldsPrompt(
    '分镜1： 5秒: 镜头沿墙头缓缓下沉。\n分镜2： 5秒: 镜头缓缓升高。\n分镜3： 5秒: 跟着他走。\n分镜4： 5秒: 甩镜接院门。',
    { mode: 'T2VA', durationSec: 20 }
  );
  assert.match(r.prompt, /The camera pedestals down at slow speed\./);
  assert.match(r.prompt, /The camera pedestals up at slow speed\./);
  assert.match(r.prompt, /The camera tracks the moving subject\./);
  assert.match(r.prompt, /The camera pans at fast speed\./);
  assert.doesNotMatch(r.prompt, /pans right at fast speed/);
});

test('元指令：中文「禁止分屏宫格 / 单镜头连续」改写成一句英文', () => {
  const zh =
    '环境、光影与陈设定性参考 <Picture 1>。若 <Picture 1> 为宫格或多画面拼图，禁止成片复刻其分格或并列布局，仅提取统一的室内空间与光线语义；须单镜头完整连续画面。';
  const out = h3.translateMetaInstructions(zh);
  assert.match(out, /^Use <Picture 1> only for the location, lighting and set dressing\./);
  assert.match(out, /Deliver one continuous single-frame shot; do not imitate any grid, split-panel or collage layout/);
  assert.doesNotMatch(out, /室内空间/);
  assert.doesNotMatch(out, /禁成片复刻|须单镜头/);
});
