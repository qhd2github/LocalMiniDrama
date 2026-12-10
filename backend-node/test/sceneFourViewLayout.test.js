const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const promptI18n = require('../src/services/promptI18n');
const sceneService = require('../src/services/sceneService');

const LEGACY_ASSEMBLED = `【画风·最高优先级】四格统一：电影感

Scene environment reference sheet — image only, no text reply.

ONE image: 2×2 grid. TL=establishing wide (full space, boundaries, context). TR=main activity zone medium shot (floor, key furnishings). BL=signature environmental detail close-up. BR=alternate angle view (same place, same lighting/time/weather, different camera angle such as elevated/low/high/oblique).

No people: no characters, silhouettes, human shadows. No text/labels/watermarks/location lettering. Same architecture, terrain, ground materials, and key props across all panels; same light, time, and weather; only focal length and camera angle may change. Unified palette and depth; high detail. Follow ART STYLE / 画风 block at the start of the user message if present.

---

【场景基础设定】
场景类型: 室内
默认光线: 夜晚暖黄

【第1格-全景建立镜头】
青石板庭院，墙头瓦当

【第2格-主体焦点区域】
庭院中央开阔地带

---

【第3格-环境特征细节】
瓦当材质特写

【第4格-角度变体】
院墙上方微俯斜角

---

Reiterate: same art style as above (电影感). No people, no text.`;

describe('场景参考图：双角度（全景 + 第二机位）', () => {
  it('版式指令：一张图两格，第二格是另一机位，锁死陈设方位', () => {
    const layout = promptI18n.getSceneGenerateImagePrompt();
    assert.match(layout, /two panels side by side \(1×2\)/);
    assert.match(layout, /second camera position/);
    assert.match(layout, /PROPS LOCKED ACROSS PANELS/);
    assert.match(layout, /same side and the same distance/);
    assert.match(layout, /props that will appear again are fully in frame/);
    assert.match(layout, /Light direction and time of day are obvious/);
    assert.doesNotMatch(layout, /2×2 grid/, '不应再要四宫格');
    assert.doesNotMatch(layout, /environmental detail close-up/, '不应再要细节特写格');
  });

  it('润色提示词：两格 + 共用陈设方位 + 光线可判，且禁止特写格', () => {
    const polish = promptI18n.getScenePolishPrompt({ app: { language: 'zh' }, style: {} });
    assert.match(polish, /两格内容设计原则/);
    assert.match(polish, /【第2格-第二机位】/);
    assert.match(polish, /陈设方位/);
    assert.match(polish, /不要\*\*画细节特写/);
    assert.doesNotMatch(polish, /【第3格/);
    assert.doesNotMatch(polish, /【第4格/);
  });

  it('单图提示词：环境参考用途（广角布局、道具不被遮挡、光线方向、画面干净）', () => {
    const single = promptI18n.getSceneGenerateSingleImagePrompt();
    assert.match(single, /environment reference/);
    assert.match(single, /Wide or medium-wide/);
    assert.match(single, /keep it wide instead of a close-up/);
    assert.match(single, /fully in frame and unobstructed/);
    assert.match(single, /Light direction and time of day are obvious/);
    assert.match(single, /No people/);
  });

  it('单图润色提示词：禁止特写/虚化，主要道具可辨、光线可判', () => {
    const singlePolish = promptI18n.getScenePolishPromptSingle({ app: { language: 'zh' }, style: {} });
    assert.match(singlePolish, /用途=环境参考图/);
    assert.match(singlePolish, /不要\*\*写特写/);
    assert.match(singlePolish, /主要道具可辨/);
    assert.match(singlePolish, /光线可判/);
  });

  it('旧版四格已存提示词：生成时换成双角度版式并丢掉第2/3格、第4格改名', () => {
    const out = sceneService.upgradeLegacySceneLayout(LEGACY_ASSEMBLED);
    assert.notEqual(out, LEGACY_ASSEMBLED);
    assert.match(out, /PROPS LOCKED ACROSS PANELS/);
    assert.match(out, /两格统一/);
    assert.doesNotMatch(out, /四格统一/);
    assert.doesNotMatch(out, /2×2 grid/);
    assert.deepEqual(out.match(/【第\d格[^】]*】/g), ['【第1格-全景建立镜头】', '【第2格-第二机位】']);
    assert.doesNotMatch(out, /庭院中央开阔地带/, '第2格焦点内容应删除');
    assert.doesNotMatch(out, /瓦当材质特写/, '第3格细节特写内容应删除');
    assert.match(out, /院墙上方微俯斜角/, '第4格内容保留为第二机位');
    assert.match(out, /场景类型: 室内/, '基础设定原样保留');
    assert.equal((out.match(/Scene environment reference sheet/g) || []).length, 1);
  });


  it('中间版本的 2×2 版式（BL=material close-up）也会被自动升级', () => {
    const variantB = LEGACY_ASSEMBLED.replace(
      'BL=signature environmental detail close-up.',
      'BL=material close-up of the signature element, from the same camera side as TL, without re-composing the space.'
    );
    const out = sceneService.upgradeLegacySceneLayout(variantB);
    assert.match(out, /two panels side by side \(1×2\)/);
    assert.doesNotMatch(out, /2×2 grid/);
    assert.doesNotMatch(out, /material close-up of the signature element/);
  });

  it('用户手改了标题行的旧版式块也能换掉', () => {
    const noHeader = LEGACY_ASSEMBLED.replace('Scene environment reference sheet — image only, no text reply.\n\n', '');
    assert.doesNotMatch(noHeader, /Scene environment reference sheet/);
    const out = sceneService.upgradeLegacySceneLayout(noHeader);
    assert.match(out, /two panels side by side \(1×2\)/);
    assert.doesNotMatch(out, /2×2 grid/);
  });

  it('幂等 + 新版/单图/空串原样返回', () => {
    const once = sceneService.upgradeLegacySceneLayout(LEGACY_ASSEMBLED);
    assert.equal(sceneService.upgradeLegacySceneLayout(once), once);

    const single = promptI18n.getSceneGenerateSingleImagePrompt();
    assert.equal(sceneService.upgradeLegacySceneLayout(single), single);

    const fresh = sceneService.buildSceneFourViewImagePrompt('【第1格-全景建立镜头】\n青石板', 'cinematic', '');
    assert.equal(sceneService.upgradeLegacySceneLayout(fresh), fresh);

    assert.equal(sceneService.upgradeLegacySceneLayout(''), '');
  });
});
