const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { sanitizeVideoStyleText } = require('../src/utils/videoStyleSanitize');
const h3 = require('../src/services/h3UniversalPrompt');

describe('视频风格清理（避免设定图背景污染成片）', () => {
  it('剔除项目画风里的「全身像，纯色背景」，保留其余画风', () => {
    const before = '卡通化3D动画电影风格，原创角色，造型简洁圆润，夸张的头身比例，鲜亮饱和的配色，光滑干净的材质，表情滑稽夸张，动作充满弹性，明亮柔和的打光，喜剧氛围，全身像，纯色背景';
    const after = sanitizeVideoStyleText(before);
    assert.equal(after, '卡通化3D动画电影风格，原创角色，造型简洁圆润，夸张的头身比例，鲜亮饱和的配色，光滑干净的材质，表情滑稽夸张，动作充满弹性，明亮柔和的打光，喜剧氛围');
  });

  it('同时清理英文设定图/纯色背景风格词', () => {
    const after = sanitizeVideoStyleText('cartoon 3D animation, bright colors, full-body shots, and a solid-color background');
    assert.equal(after, 'cartoon 3D animation, bright colors');
  });

  it('H3 提示词不再包含 solid-color background / 纯色背景', () => {
    const out = h3.toH3PromptJson(
      '画面风格和类型: 卡通化3D动画电影风格\n生成一个由以下2个分镜组成的视频。\n分镜1： 2秒: 阿溜站在院子里，无对白。\n分镜2： 3秒: 阿溜抡起锤子，无对白。',
      {
        refCount: 3,
        refRoles: ['bridge', 'environment', 'character'],
        refNames: ['', '范家破院', '阿溜'],
        styleEn: '卡通化3D动画电影风格，原创角色，全身像，纯色背景',
        durationSec: 5,
      }
    );
    assert.equal(out.ok, true, out.error);
    const parsed = JSON.parse(out.promptJson);
    assert.doesNotMatch(parsed.detailed_description, /solid-color background|white background|纯色背景|全身像/);
    assert.match(parsed.detailed_description, /卡通化3D动画电影风格/);
    // 场景参考图必须作为每帧背景，不能被设定图的白底替换
    assert.match(parsed.subject_definitions, /environment must stay visible as the background of every shot/i);
  });
});

describe('H3 单实例角色约束（避免上一镜的手/动作被补成第二个人）', () => {
  it('镜头级 prompt 声明每个角色只出现一次', () => {
    const out = h3.toH3PromptJson(
      '画面风格和类型: 卡通化3D动画电影风格\n分镜1： 2秒: 阿溜把锤头砸在钟上，无对白。\n分镜2： 3秒: 阿溜贴在钟前发抖，无对白。',
      {
        refCount: 4,
        refRoles: ['bridge', 'environment', 'character', 'prop'],
        refNames: ['', '范家破院', '阿溜', '大木锤'],
        durationSec: 5,
      }
    );
    assert.equal(out.ok, true, out.error);
    const parsed = JSON.parse(out.promptJson);
    assert.match(parsed.summary, /exactly one instance of each listed character/i);
    assert.match(parsed.subject_definitions, /never turn it into an additional person or a second copy/i);
  });
});
