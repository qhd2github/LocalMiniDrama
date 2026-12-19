'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const promptI18n = require('../src/services/promptI18n');
const angleService = require('../src/services/angleService');
const sb = require('../src/services/episodeStoryboardService');
const h3 = require('../src/services/h3UniversalPrompt');

// ── 1. 分镜系统提示词：不再"动态优先/20%"，改成按内容设计 ──────────────
test('分镜提示词：删掉「固定≤20%」「进阶运镜」，改成一条链+内容判定表', () => {
  const zh = promptI18n.getStoryboardSystemPrompt({ app: { language: 'zh' }, style: {} });
  assert.doesNotMatch(zh, /20%/, '不应再有固定镜头占比硬指标');
  assert.doesNotMatch(zh, /固定镜头不得超过/, '不应再有固定镜头占比硬指标');
  assert.match(zh, /一镜一个动作节拍、一条主运镜/);
  assert.match(zh, /运镜：默认 static/);
  assert.match(zh, /准入测试/);
  assert.match(zh, /不跳轴/);
  assert.match(zh, /可用：static、push、pull、pan、tilt、tracking、crane_up、crane_dn、orbit/);
  // 默认正文（设置页可编辑的那份）与线上一致
  const def = promptI18n.getDefaultPromptBody('storyboard_system');
  assert.doesNotMatch(def, /20%/);
  assert.match(def, /一镜一个动作节拍、一条主运镜/);
});

test('分镜提示词 EN：不再 dynamic-priority，保留一条链规则', () => {
  const en = promptI18n.getStoryboardSystemPrompt({ app: { language: 'en' }, style: {} });
  assert.doesNotMatch(en, /shall not exceed 20%/i);
  assert.match(en, /One chain per shot/);
  assert.match(en, /No crossing the axis/);
});

// ── 2. camera_angle 两段式（侧别必填）────────────────────────────────
test('camera_angle 要求两段式（侧别+俯仰）', () => {
  const zh = promptI18n.getStoryboardSystemPrompt({ app: { language: 'zh' }, style: {} });
  assert.match(zh, /两段式必填/);
  assert.match(zh, /左侧过肩/);
  assert.match(zh, /俯仰（平视\/仰拍\/俯拍\/虫眼）/);
});

// ── 3. 侧别解析：左/右/前后能吃准，裸「侧面」与 background 不误判 ────────
test('parseFromLegacyText：侧别解析（含过肩写法）', () => {
  assert.equal(angleService.parseFromLegacyText('左侧过肩 平视', '').h, 'left');
  assert.equal(angleService.parseFromLegacyText('右侧过肩 平视', '').h, 'right');
  assert.equal(angleService.parseFromLegacyText('右前 45° 俯拍', '').h, 'front_right');
  assert.equal(angleService.parseFromLegacyText('后左 仰拍', '').h, 'back_left');
  assert.equal(angleService.parseFromLegacyText('背面 平视', '').h, 'back');
  assert.equal(angleService.parseFromLegacyText('正面 平视', '').h, 'front');
});

test('parseFromLegacyText：裸「侧面」不判左右；英文 background 不会被当成背面', () => {
  assert.equal(angleService.parseFromLegacyText('侧面', '').h, 'front', '裸侧面应走默认');
  assert.equal(angleService.parseFromLegacyText('左侧面', '').h, 'left');
  assert.equal(angleService.parseFromLegacyText('background shot 平视', '').h, 'front');
});

// ── 4. 全能文案：一条链 + 落点 + 承接，不再"至少两步运镜" ────────────────
test('全能文案规范：不再要求两步运镜，要求落点与承接', () => {
  const zh = promptI18n.getUniversalOmniMultiBeatFormatSpec({ language: 'zh' });
  assert.doesNotMatch(zh, /至少两步运镜/);
  assert.match(zh, /一条主运镜链/);
  assert.match(zh, /落点（硬性）/);
  assert.match(zh, /承接上一镜（硬性）/);

  const sys = promptI18n.getUniversalOmniSegmentPrompt();
  assert.doesNotMatch(sys, /≥2 moves/);
  assert.match(sys, /ONE primary camera move per line/);
  assert.match(sys, /landing clause/i);
});

// ── 5. 分批续写：注入上一镜机位/落点锚点 ─────────────────────────────
test('提取落点：停在/落定在/收在 之后到句末；捞不到退回末句', () => {
  assert.equal(sb.extractCameraLanding('镜头缓推，他抱起襁褓，画面停在婴儿熟睡的小脸上。'), '婴儿熟睡的小脸上');
  assert.equal(sb.extractCameraLanding('镜头缓拉，最后落定在门框边的空位'), '门框边的空位');
  assert.match(sb.extractCameraLanding('一整段没有落点词的描述，最后一句话在这里'), /最后一句话在这里/);
  assert.equal(sb.extractCameraLanding(''), '');
});

test('分批续写注入 PREV_SHOT_ANCHOR（movement/angle_h/shot_type/landing）', () => {
  const block = sb.buildBatchContinueBlock({
    rows: [{
      storyboard_number: 5, segment_index: 1, segment_title: '行宫降生', title: '取名文叔',
      action: '抱起襁褓', movement: 'push', angle_h: 'left', shot_type: '中景',
      universal_segment_text: '镜头缓推，他抱起襁褓，画面停在婴儿熟睡的小脸上。',
    }],
    batchN: 5,
    appendFrom: 5,
  });
  assert.match(block, /PREV_SHOT_ANCHOR/);
  assert.match(block, /movement: push/);
  assert.match(block, /angle_h: left/);
  assert.match(block, /shot_type: 中景/);
  assert.match(block, /landing: 婴儿熟睡的小脸上/);
  assert.match(block, /不许跳轴/);
});

// ── 6. H3 英文映射：定镜/停住 也能翻成静态机位 ────────────────────────
test('H3 运镜映射：定镜能翻成静态机位；缓推+停住 仍以主运镜为准', () => {
  assert.equal(h3.buildCameraSentence('镜头定镜，画面停在他侧脸上'), 'The camera holds a static shot.');
  assert.match(h3.buildCameraSentence('镜头缓推至他眼睛后停住'), /pushes in/);
});
