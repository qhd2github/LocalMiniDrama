const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const promptI18n = require('../src/services/promptI18n');
const lib = require('../src/services/characterLibraryService');

const STYLE_EN = 'photorealistic, ultra-detailed, 8k uhd, sharp focus, natural lighting, real skin texture, RAW photo';

describe('角色参考表提示词（2026-11-28 优化）', () => {
  it('版式指令不含否定句 / 元指令 / 文字渲染要求', () => {
    const layout = promptI18n.getRoleGenerateImagePrompt();
    assert.doesNotMatch(layout, /\bNOT\b/i, '正向提示词不应出现 NOT');
    assert.doesNotMatch(layout, /\bno text reply\b/i);
    assert.doesNotMatch(layout, /\bNo (watermark|environment|color-swatch)/i);
    assert.doesNotMatch(layout, /must be legible/i, '不应要求画面上渲染文字');
    assert.doesNotMatch(layout, /Industrial character reference sheet/i, '旧版营销式开头应移除');
  });

  it('版式指令精简（≤ 800 字符），且保留关键版式信息', () => {
    const layout = promptI18n.getRoleGenerateImagePrompt();
    assert.ok(layout.length <= 800, `layout length ${layout.length}`);
    assert.match(layout, /face hero close-up/i);
    assert.match(layout, /front full-body/i);
    assert.match(layout, /back full-body/i);
    assert.match(layout, /profile face close-up/i);
    assert.match(layout, /white background/i);
  });

  it('画风只出现一次，不再有 Reiterate 重复块', () => {
    const prompt = lib.buildFourViewImagePrompt('【FACE HERO CLOSE-UP】男性，四十岁，眉骨突出', STYLE_EN, '');
    assert.equal((prompt.match(/photorealistic/gi) || []).length, 1, '风格词应只出现一次');
    assert.doesNotMatch(prompt, /Reiterate/i);
    assert.doesNotMatch(prompt, /MANDATORY ART STYLE/i);
    assert.match(prompt, /^Art style: photorealistic/);
  });

  it('中文画风在没有英文风格时兜底，且不重复', () => {
    const prompt = lib.buildFourViewImagePrompt('男性，四十岁', '', '超写实摄影风格，真实皮肤纹理');
    assert.match(prompt, /画风：超写实摄影风格/);
    assert.equal((prompt.match(/超写实摄影风格/g) || []).length, 1);
  });

  it('性别锁定仍然生效（男 / 女）', () => {
    const male = lib.buildFourViewImagePrompt('男性，四十岁，西装', STYLE_EN, '');
    assert.match(male, /Male character only/);
    const female = lib.buildFourViewImagePrompt('女性，二十岁，长裙', STYLE_EN, '');
    assert.match(female, /Female character only/);
  });

  it('整体长度受控（比旧版短，≤ 1600 字符）', () => {
    const desc = '【FACE HERO CLOSE-UP｜左竖栏】\n主脸特写：额头宽阔，眉骨突出，狭长眼型，鼻梁高挺\n【FRONT VIEW】\n正面全身：深炭灰西装';
    const prompt = lib.buildFourViewImagePrompt(desc, STYLE_EN, '超写实摄影风格');
    assert.ok(prompt.length <= 1600, `prompt length ${prompt.length}`);
  });

  it('默认负面词覆盖网格/拼贴/文字/水印/环境', () => {
    const neg = lib.ROLE_SHEET_NEGATIVE_PROMPT;
    for (const token of ['2x2 grid', 'collage', 'watermark', 'text', 'environment', 'blurry', 'jpeg artifacts']) {
      assert.ok(neg.toLowerCase().includes(token), `缺少 ${token}`);
    }
  });

  it('自定义负面词合并时不重复追加已有项', () => {
    const merged = lib.buildRoleSheetNegativePrompt('lowres, my custom token');
    assert.match(merged, /^lowres, my custom token/);
    assert.equal((merged.match(/lowres/gi) || []).length, 1);
    assert.ok(merged.includes('2x2 grid'));
    assert.equal(lib.buildRoleSheetNegativePrompt(''), lib.ROLE_SHEET_NEGATIVE_PROMPT);
  });

  it('质量词不重复：画风已含 sharp focus 时只出现一次', () => {
    const prompt = lib.buildFourViewImagePrompt('【FRONT VIEW】正面全身：深炭灰西装', 'photorealistic, sharp focus, RAW photo', '');
    assert.equal((prompt.match(/sharp focus/gi) || []).length, 1);
  });

  it('没有画风时质量词兜底补齐', () => {
    const prompt = lib.buildFourViewImagePrompt('普通描述', '', '');
    assert.match(prompt, /sharp focus/);
    assert.match(prompt, /RAW photo/);
  });

  it('清洗润色结果：丢掉中文标题栏与空分区占位', () => {
    const desc = '【标题栏】\n林薇\n\n【FACE HERO CLOSE-UP】\n白皙皮肤，上扬眉\n\n【SIGNATURE PROP / EQUIPMENT DETAIL｜可选】\n无原文依据，不设此项';
    const clean = lib.sanitizeFourViewDescription(desc);
    assert.doesNotMatch(clean, /林薇/);
    assert.doesNotMatch(clean, /无原文依据/);
    assert.match(clean, /FACE HERO CLOSE-UP/);
  });

  it('质量词去重忽略连字符差异（ultra-detailed vs ultra detailed）', () => {
    const prompt = lib.buildFourViewImagePrompt('普通描述', 'photorealistic, ultra-detailed, sharp focus', '');
    assert.equal((prompt.match(/ultra-?detailed/gi) || []).length, 1);
    assert.equal((prompt.match(/sharp focus/gi) || []).length, 1);
  });

  it('旧版识别函数保留（仅用于提示，不再触发自动覆盖）', () => {
    assert.equal(lib.isLegacyFourViewPrompt('Industrial character reference sheet — image only, no text reply.'), true);
    assert.equal(lib.isLegacyFourViewPrompt('ONE image, single canvas (NOT a 2×2 or 4×4 grid)'), true);
    assert.equal(lib.isLegacyFourViewPrompt('Art style: photorealistic\n\nCharacter reference sheet on one single canvas'), false);
    assert.equal(lib.isLegacyFourViewPrompt(''), false);
  });
});

describe('描述语言按模型族切换（SDXL 读不懂中文）', () => {
  it('识别 SDXL 系模型', () => {
    for (const m of ['juggernaut-xl-scene', 'juggernaut-xl-guofeng', 'realvis-xl', 'sdxl-base', 'pony-v6']) {
      assert.equal(lib.prefersEnglishDescription(m), true, m);
    }
    for (const m of ['T01-Krea2文生图超强写实质感', 'flux2-klein-ref', 'A03-H3-文生图', '']) {
      assert.equal(lib.prefersEnglishDescription(m), false, m);
    }
    assert.equal(lib.prefersEnglishDescription(null), false);
  });

  it('英文模式在润色提示词里强制英文分区内容', () => {
    const cfg = { app: { language: 'zh' }, style: {} };
    const zh = promptI18n.getRolePolishPrompt(cfg);
    const en = promptI18n.getRolePolishPrompt(cfg, { descriptionLang: 'en' });
    assert.doesNotMatch(zh, /所有分区的内容必须用英文书写/);
    assert.match(en, /所有分区的内容必须用英文书写/);
    assert.ok(en.length > zh.length);
  });
});

describe('polished_prompt 只存分区内容，画风/版式生成时再拼', () => {
  it('识别「已拼好的整段」避免二次包裹', () => {
    assert.equal(lib.isFullAssembledPrompt('Art style: photorealistic.\n\n【FACE】x'), true);
    assert.equal(lib.isFullAssembledPrompt('Character reference sheet on one single canvas'), true);
    assert.equal(lib.isFullAssembledPrompt('Male character only: masculine build'), true);
    assert.equal(lib.isFullAssembledPrompt('【FACE HERO CLOSE-UP】\n圆脸，细长眼'), false);
    assert.equal(lib.isFullAssembledPrompt(''), false);
  });

  it('分区内容 → 组装出含画风与版式的整段', () => {
    const out = lib.composeFourViewPrompt('【FACE HERO CLOSE-UP】\n圆脸', 'photorealistic, sharp focus', '');
    assert.match(out, /^Art style: photorealistic/);
    assert.match(out, /Character reference sheet on one single canvas/);
    assert.match(out, /FACE HERO CLOSE-UP/);
  });

  it('旧版整段原样返回（不二次包裹）', () => {
    const legacy = 'Art style: old style.\n\n【FACE】x';
    assert.equal(lib.composeFourViewPrompt(legacy, 'new style', ''), legacy);
  });
});
