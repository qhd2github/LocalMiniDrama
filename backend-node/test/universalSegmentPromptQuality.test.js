'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const fmt = require('../src/services/universalOmniMultiBeatFormat');
const promptI18n = require('../src/services/promptI18n');

test('风格行跟随项目风格：动漫项目不写「真人写实」', () => {
  assert.match(fmt.buildUniversalStyleLine('中国历史古装剧风格'), /^画面风格和类型: 真人写实, 电影风格, 高清画质, /);
  const anime = fmt.buildUniversalStyleLine('日本动漫画风');
  assert.doesNotMatch(anime, /真人写实/);
  assert.match(anime, /电影风格, 高清画质, 日本动漫画风/);
  // 没给风格时退回写实兜底
  assert.match(fmt.buildUniversalStyleLine(''), /真人写实/);
});

test('单镜头正文预算按 12 字/秒，且不低于 24 字', () => {
  assert.equal(fmt.universalSingleShotBudget(4), 48);
  assert.equal(fmt.universalSingleShotBudget(5), 60);
  assert.equal(fmt.universalSingleShotBudget(1), 24);
  assert.equal(fmt.universalSingleShotBudget(undefined), 60);
});

test('兜底文案的风格行使用项目风格（不再硬写真人写实）', () => {
  const anime = fmt.buildFallbackUniversalMultiBeatText(
    { location: '教室', time: '黄昏', atmosphere: '夕照斜射' },
    { durationSec: 4, action: '合上笔记本', result: '她抬头', dialogue: '' },
    '日本动漫画风'
  );
  assert.doesNotMatch(anime.split('\n')[0], /真人写实/);
  assert.equal(anime.split('\n').length, 4, '4 秒 → 1 个子分镜 → 4 行');
  assert.match(anime, /^分镜1： 4秒:/m);
});

test('系统提示词：第 1 行风格按 STYLE_HINT，单镜头有字数预算', () => {
  const sys = promptI18n.getUniversalOmniSegmentPrompt();
  assert.doesNotMatch(sys, /MUST include 真人写实/);
  assert.match(sys, /never for anime\/illustration projects/);
  assert.match(sys, /Respect the character budget/);
  const zh = promptI18n.getUniversalOmniMultiBeatFormatSpec({ language: 'zh' });
  assert.match(zh, /禁写「真人写实」/);
  // 多子分镜的字/秒表仍在：时长由内容决定，不许平均分
  assert.match(zh, /禁止把总时长平均分给各段/);
});

test('音频尾（音效/配乐）给 MiniMax H3 的音频字段用，不污染分镜正文', () => {
  const svc = require('../src/services/segmentVideoService');
  const h3 = require('../src/services/h3UniversalPrompt');
  const text = [
    '画面风格和类型: 真人写实, 电影风格, 高清画质',
    '生成一个由以下1个分镜组成的视频。',
    '环境参考 @图片1。须单镜头完整连续画面。',
    '分镜1： 4秒: 镜头缓推向 @图片2 的手，他把被角掖严。无对白。',
    '音效：炭火轻爆，窗外风过松枝，布料摩擦',
    '配乐：低音弦乐缓入，克制',
  ].join('\n');

  const parsed = svc.parseUniversalBeats(text);
  assert.equal(parsed.beats.length, 1);
  assert.doesNotMatch(parsed.beats[0].text, /炭火|弦乐/, '音频行不能并进分镜正文');

  const out = h3.toH3PromptJson(text, { refCount: 2, refRoles: ['environment', 'character'] });
  const json = JSON.parse(out.promptJson);
  assert.match(json.overall_soundscape, /炭火/);
  assert.match(json.non_diegetic_music, /弦乐/);
});

test('生成提示词：允许可选音频尾，且要求不写占位', () => {
  const sys = promptI18n.getUniversalOmniSegmentPrompt();
  assert.match(sys, /OPTIONAL AUDIO TAIL/);
  assert.match(sys, /音效：/);
  assert.match(sys, /配乐：/);
  const zh = promptI18n.getUniversalOmniMultiBeatFormatSpec({ language: 'zh' });
  assert.match(zh, /可选音频尾/);
  assert.match(zh, /H3/);
});

test('H3 配乐：英文化结果进 non_diegetic_music，没给才退回 N/A', () => {
  const { assembleH3Prompt } = require('../src/services/videoClient');
  const refPreview = {
    mode: 'Ref2VA',
    json: JSON.stringify({
      subject_definitions: [],
      summary: '[reference generation] a guard pushes the door open.',
      retention_analysis: {},
      detailed_description: '中文草稿',
      overall_soundscape: '中文音效',
      non_diegetic_music: '低音弦乐',
    }),
  };
  const withMusic = JSON.parse(assembleH3Prompt(refPreview, {
    body: 'English body.',
    soundscape: 'Charcoal crackles, wind through pines.',
    music: 'Sparse low strings enter slowly, restrained.',
  }).json);
  assert.match(withMusic.non_diegetic_music, /Sparse low strings/);
  assert.match(withMusic.overall_soundscape, /Charcoal crackles/);

  const noMusic = JSON.parse(assembleH3Prompt(refPreview, {
    body: 'English body.',
    soundscape: 'No voices.',
    music: '',
  }).json);
  assert.equal(noMusic.non_diegetic_music, '低音弦乐', '英文化没给时退回文案里的配乐，而不是丢掉');

  const wronglyDropped = JSON.parse(assembleH3Prompt(refPreview, {
    body: 'English body.',
    soundscape: 'No voices.',
    music: 'N/A',
  }).json);
  assert.equal(wronglyDropped.non_diegetic_music, '低音弦乐', '英文化把已请求的配乐写成 N/A 时不能悄悄丢掉');

  const base = assembleH3Prompt({ mode: 'T2VA', prompt: 'integrated_multimodal_description: x' }, {
    body: 'English body.',
    soundscape: 'No voices.',
    music: 'A single sustained drone.',
  });
  assert.match(base.prompt, /non_diegetic_music: A single sustained drone\./);
});

// ── 参考上一分镜画面关闭时，提示词不能再把「上一镜画面」占成 @图片1 ──
test('参考上一分镜画面开关关闭时，bundle 不把上一镜画面当参考槽位', () => {
  const lib = require('../src/services/universalSegmentPromptBundle');
  const fs = require('fs');
  const src = fs.readFileSync(require('path').join(__dirname, '..', 'src/services/universalSegmentPromptBundle.js'), 'utf8');
  assert.match(src, /Number\(sb\.link_tail_prev\) === 1 && hasPrevStoryboard/, '槽位必须由 link_tail_prev 开关 + 是否有上一镜控制');
  assert.match(src, /link_tail_prev/, 'SELECT 必须带出 link_tail_prev');
  assert.equal(typeof lib.buildUniversalSegmentUserPromptBundle, 'function');
});
