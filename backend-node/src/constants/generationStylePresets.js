'use strict';

/**
 * 与 frontweb/src/constants/styleOptions.js 的 value 选项一致。
 * 当 DB 仅有 dramas.style（下拉 value）而无 metadata.style_prompt_* 时，后端据此展开为完整提示词。
 * 若修改前端选项，请同步更新本文件。
 */
const PRESETS = [
  ['live_action_cinematic',
    '电影实拍质感，照片级写实电影摄影风格，真实自然的光影与材质细节，电影级明暗层次，柔和高光与丰富暗部，浅景深，35mm/50mm电影镜头，细腻胶片颗粒，低饱和克制的电影调色，真实镜头光学质感，自然运动模糊，高清影视级画质',
    'cinematic live-action film look, photorealistic cinematic photography, natural realistic lighting and material detail, rich cinematic tonal range with soft highlights and deep shadow detail, shallow depth of field, 35mm and 50mm cinema lenses, fine film grain, restrained low-saturation cinematic color grade, authentic lens optics, natural motion blur, high-definition cinema image quality'],
  ['3d_cartoon_film',
    '院线级3D卡通动画电影质感，高级风格化3D CGI动画渲染，圆润鲜明的造型语言，细腻PBR材质与柔和次表面散射，电影级全局光照、柔和轮廓光与通透体积光，明快而和谐的高级配色，富有想象力的精致细节，电影镜头构图与浅景深，流畅的动画电影画面',
    'theatrical 3D cartoon animated feature film look, high-end stylized 3D CGI animation rendering, appealing rounded forms, refined PBR materials and soft subsurface scattering, cinematic global illumination, soft rim light, luminous volumetric atmosphere, vibrant harmonious color palette, richly detailed imaginative design, cinematic lens composition and shallow depth of field, polished animated movie frame'],
  ['realistic', '超写实摄影风格，精准自然光照，真实皮肤纹理，锐利对焦', 'photorealistic, sharp focus, natural lighting, real skin texture, film grain'],
  ['cinematic', '电影级大片画面，变形镜头压缩感，胶片颗粒质感，伦勃朗式戏剧性布光，浅景深虚化背景，专业调色风格，史诗级构图，35mm胶片美学，宽画幅银幕比例', 'cinematic movie still, anamorphic lens, film grain, dramatic rembrandt lighting, shallow depth of field, color graded, epic composition, professional cinematography, 35mm film, widescreen'],
  ['documentary', '纪录片摄影风格，自然可用光源，抓拍式真实瞬间，手持摄影机晃动感，新闻摄影美学，粗粝真实质感，颗粒感胶片，非摆拍自然状态', 'documentary photography style, natural available light, candid authentic moment, handheld camera look, photojournalism, raw gritty realism, grain texture, unposed'],
  ['noir', '黑色电影风格，高对比度黑白影调，强烈明暗光影雕刻，百叶窗投影光纹，1940年代侦探片氛围，悬疑神秘气质，烟雾缭绕与雨夜街景', 'film noir, dramatic high-contrast black and white, hard chiaroscuro shadows, venetian blind light patterns, moody 1940s detective aesthetic, mystery atmosphere, smoke and rain'],
  ['retro film', '复古胶片摄影美学，柯达色彩体系，漏光与光晕效果，浓重35mm胶片颗粒，褪色暖调色彩，模拟胶片质感，怀旧复古氛围，轻微过曝处理', 'vintage retro film photography, kodachrome color palette, light leaks, heavy 35mm grain, faded warm tones, analog film aesthetics, nostalgic atmosphere, slightly overexposed'],
  ['horror', '恐怖氛围渲染，阴暗压抑情绪，浓厚大气雾气，深重戏剧阴影，诡异冷色布光，令人不安的构图，哥特元素点缀，去饱和暗调色板，心理悬疑张力', 'horror atmosphere, dark ominous mood, dense atmospheric fog, deep dramatic shadows, eerie cold lighting, unsettling composition, gothic elements, desaturated dark palette, psychological tension'],
  ['anime style', '日本动漫画风，精细赛璐璐上色，清晰黑色线稿，高饱和鲜艳配色，极具表现力的角色设计，动画工作室级别质量，漫画美学影响，关键帧视觉插图风格', 'anime style, Japanese animation, clean cel shading, precise black linework, vibrant saturated colors, expressive character design, studio quality, manga influence, key visual illustration'],
  ['comic style', '欧美漫画风格，粗犷墨线勾勒，半调网点纹理，充满动感的动作构图，平涂鲜艳色彩，超级英雄插画美学，墨水上色分格效果', 'western comic book style, bold ink linework, halftone dot texture, dynamic action composition, flat vibrant colors, superhero illustration aesthetic, inked and colored panels'],
  ['cartoon', '卡通插画风格，简洁粗犷轮廓线，平涂纯色块面，夸张表情与肢体动作，活泼友好的设计感，欧美动画片风格，干净的矢量感画质', 'cartoon illustration, simple bold outlines, flat solid colors, exaggerated expressive features, playful friendly design, western animation style, clean vector-like quality'],
  ['2d animation', '二维动画风格，流畅动画单帧画面，干净平面设计感，粗犷轮廓线条，鲜艳饱和色彩，动画长片级别质量，关键帧插画美学', '2D animation style, smooth animated frame, clean flat design, bold outlines, vibrant colors, animated feature film quality, keyframe illustration'],
  ['realistic anime', '写实二次元风格，动漫角色比例与精致五官，真实皮肤与头发微细节，细腻赛璐璐与软写实混合上色，电影级体积光与环境反射，现代都市或室内真实场景，镜头感构图与浅景深，保留二次元清晰轮廓同时具备影视级材质质感，日漫与国漫高质量宣传视觉气质', 'realistic anime style, anime character proportions with refined facial features, realistic skin texture and detailed hair strands, hybrid cel shading and soft semi-realistic rendering, cinematic volumetric lighting and environment reflections, modern urban or interior real-world setting, cinematic composition with shallow depth of field, keep clean anime linework while preserving film-grade material realism, high-end Japanese and Chinese anime promotional visual aesthetic'],
  ['urban 3d', '都市三维风格，当代摩天楼与玻璃幕墙街景，钢混结构与金属反光，PBR物理材质与柔和全局光照，天空与建筑环境反射，轻微景深虚化车流与行人轮廓，干净偏写实三维渲染，国产都市剧与商业广告CG常见气质，高细节环境光遮蔽与体积雾点缀', 'urban contemporary 3D CGI, modern skyscrapers and glass curtain wall streetscape, steel concrete architecture with subtle metal reflections, PBR materials soft global illumination sky and building reflections, gentle depth of field for traffic and pedestrian silhouettes, clean semi-realistic 3D render Chinese urban drama and commercial CG aesthetic, high detail ambient occlusion light atmospheric haze'],
  ['ink wash', '中国传统水墨画风格，泼墨写意技法，单色笔墨晕染，竹毫笔触肌理，极简留白构图，宣纸纸张质感，诗意朦胧云雾氛围，国画工笔与写意结合', 'traditional Chinese ink wash painting, sumi-e style, monochrome brushwork, bamboo brush strokes, minimalist composition, generous negative space, xuan paper texture, poetic misty atmosphere, guohua style'],
  ['chinese style', '中国传统美学，精致汉服服饰，朱红描金器物，精工刺绣纹样，明清朝代设计元素，古典建筑与亭台楼阁，景深悠远的意境', 'Chinese traditional aesthetics, elegant hanfu costumes, red lacquer and gold ornaments, intricate embroidered patterns, Ming-Qing dynasty design elements, classical architecture, atmospheric depth'],
  ['historical', '中国历史古装剧风格，唐宋朝代电影美学，飘逸汉服广袖，皇宫殿宇建筑，古典园林景观，浓郁暖调色彩分级，高制作水准影视质感', 'Chinese historical drama, ancient China setting, Tang-Song dynasty cinematic aesthetic, flowing traditional hanfu robes, imperial palace architecture, classical garden, rich warm color grading, high production value'],
  ['wuxia', '武侠史诗画风，古代中国山河背景，丝绸长袍飞扬动感，云雾缥缈的山水胜景，戏剧性剑术对决姿态，水墨晕染氛围影响，侠客剑士英雄美学，史诗宽幅电影构图，烟雾光芒交织的悬疑气氛', 'wuxia martial arts epic, ancient China, flowing silk robes in dynamic motion, misty mountain landscape, dramatic sword fighting pose, atmospheric ink wash influence, hero and swordsman aesthetic, cinematic epic wide shot, moody fog and light rays'],
  ['2d gufeng', '国产二维古风插画，清瘦线稿与赛璐璐平涂，低饱和雅致配色，汉服与发饰精细刻画，亭台楼阁或山水留白，网文封面与番剧人设常见气质，干净无噪点数码绘', 'Chinese 2D guofeng illustration, delicate linework and cel shading, soft muted elegant palette, detailed hanfu and hair ornaments, pavilion or misty landscape, web novel cover and donghua character art style, clean digital painting'],
  ['xianxia 3d', '仙侠玄幻三维渲染，空灵仙境氛围，灵力流光与法术粒子，广袖仙袍与玉冠发饰，云海奇峰与宫阙楼阁，国产仙侠剧与游戏CG审美，柔和体积光与景深', 'Chinese xianxia fantasy 3D render, ethereal immortal realm, spiritual glow and spell particles, flowing immortal robes and jade hair crown, sea of clouds and celestial palace, Chinese fantasy drama and game CG aesthetic, soft volumetric light and depth of field'],
  ['gufeng 3d', '古风写实三维角色与场景，次表面散射肤质与丝绸布料，高盘发与步摇细节，宫殿园林或市井街景，古装剧级服化道，暖调电影级调色，精致但不过分卡通', 'Chinese historical 3D realistic character and scene, subsurface skin and silk fabric detail, elaborate hairpins and hanfu, palace garden or ancient street, costume drama level production design, warm cinematic color grading, refined semi-realistic 3D'],
  ['neo chinese guochao', '新中式国潮视觉，传统纹样与书法笔触融入现代平面设计，高饱和撞色与霓虹点缀，祥云龙纹水墨几何化，海报插画感，年轻潮流与东方符号并存', 'neo-Chinese guochao graphic style, traditional patterns and brush strokes in modern flat design, bold saturated colors with neon accents, stylized clouds dragons ink geometry, poster illustration vibe, youthful street fashion meets oriental motifs'],
  ['neo gufeng', '新古风插画，在古典意境上偏清新明亮，柔焦轮廓与细腻渐变，言情与仙侠题材常见，人物唯美表情细腻，背景水墨氤氲但不压抑，适合竖版封面', 'neo guofeng illustration, classical mood with fresh bright tones, soft edges and smooth gradients, romance and xianxia novel aesthetic, delicate faces and expressive eyes, misty ink wash background, vertical cover art composition'],
  ['urban romance comic', '都市现代言情漫画风，明亮清透上色，写字楼咖啡厅街景，人物美型大眼简化鼻唇，条漫分镜感，点缀星光或柔焦浪漫光斑，国产现言漫常见甜宠气质', 'urban contemporary romance manhua style, bright clean coloring, office cafe city street backgrounds, pretty stylized faces big eyes, webcomic panel feel, sparkle and soft bokeh romantic lighting, sweet modern Chinese romance comic aesthetic'],
  ['korean romance webtoon', '韩式条漫纯爱画风，极简干净线稿，柔和粉彩与渐变，角色清秀少年感，竖构图留白，心跳初恋氛围，柔边阴影与高光，类似韩国恋爱类网漫', 'Korean romance webtoon style, clean minimal linework, soft pastel gradients, delicate youthful characters, vertical scroll composition, innocent first love mood, soft cel shading and highlights, Korean BL or romance manhwa aesthetic'],
  ['watercolor', '水彩绘画风格，湿润叠色柔边，透明色彩晕染，流动颜料自然扩散，纸张纤维质感，印象派笔触，明亮柔和色调，精致手绘插画质量', 'watercolor painting, soft wet-on-wet edges, transparent color washes, flowing pigment blooms, delicate paper texture, impressionistic strokes, luminous pastel tones, fine art illustration'],
  ['oil painting', '布面油画风格，厚涂肌理质感，有力方向性笔触，深沉饱和色彩，古典大师明暗对比光法，博物馆级精品，文艺复兴美学传承', 'oil painting on canvas, rich impasto textures, thick directional brushwork, deep saturated colors, old master chiaroscuro lighting, museum quality fine art, classical Renaissance aesthetic'],
  ['sketch', '精细铅笔素描，石墨绘画质感，精准排线与交叉网线，明暗调子处理，美术速写本质量，黑白单色，原始艺术张力，炭笔纸面肌理', 'detailed pencil sketch, graphite drawing, precise hatching and crosshatching, tonal shading, fine art sketchbook quality, monochrome, raw artistic energy, charcoal texture'],
  ['woodblock print', '传统木刻版画风格，浮世绘美学，大块平涂色域，有限和谐色系，日本版画制作美学，图形化线条，北斋构图风格', 'traditional woodblock print, ukiyo-e inspired, bold flat color areas, limited harmonious palette, Japanese printmaking aesthetic, graphic linework, Hokusai style composition'],
  ['impressionist', '印象派油画风格，松散表现性笔触，斑驳阳光光影效果，鲜明互补色彩，莫奈雷诺阿风格，户外写生自然光，大气光色交融', 'impressionist oil painting, loose expressive brushstrokes, dappled sunlight effect, vibrant complementary colors, Monet-Renoir style, plein air outdoor painting, atmospheric light and color'],
  ['fantasy', '史诗奇幻数字艺术，神奇空灵大气，戏剧性黄金时刻光效，神话生物与魔法世界，壮阔全景风光，高度细腻概念艺术，绘画插图质量', 'epic fantasy digital art, magical ethereal atmosphere, dramatic golden hour lighting, mythical creatures and enchanted world, sweeping landscape, highly detailed concept art, painterly illustration quality'],
  ['dark fantasy', '黑暗奇幻艺术风格，哥特式阴郁氛围，压抑暗沉色调，戏剧性边缘补光，克苏鲁秘法元素，巴洛克繁复细节，严酷粗粝的世界观，恐怖奇幻交融', 'dark fantasy art, gothic ominous atmosphere, brooding dark palette, dramatic rim lighting, eldritch and arcane elements, baroque ornate detail, grim and gritty world, horror fantasy crossover'],
  ['sci-fi', '科幻概念艺术，未来科技元素，全息投影界面，先进文明设计美学，简洁科幻质感，太空时代材质，发光交互界面，硬科幻写实风格', 'science fiction concept art, futuristic technology, holographic displays, sleek advanced civilization design, clean sci-fi aesthetic, space age materials, glowing interfaces, hard sci-fi realism'],
  ['cyberpunk', '赛博朋克美学，霓虹浸润雨后街道，反乌托邦巨型都市，高科技低生活世界，发光广告牌林立，漆黑雨夜氛围，霓虹粉紫与电光蓝，银翼杀手黑色电影气质', 'cyberpunk aesthetic, neon-soaked rain-slicked streets, dystopian megacity, high tech low life, glowing advertising billboards, dark wet night, neon pink magenta and electric blue, blade runner noir atmosphere'],
  ['steampunk', '蒸汽朋克美学，维多利亚时代工业幻想，光亮黄铜齿轮与铜管构件，蒸汽驱动机械装置，棕褐色暖调，精巧机械装置，护目镜与礼帽造型，华丽钟表机芯细节', 'steampunk aesthetic, Victorian era industrial fantasy, polished brass gears and copper cogs, steam powered machinery, sepia warm tones, elaborate mechanical contraptions, goggles and top hats, ornate clockwork'],
  ['post-apocalyptic', '末世废土荒漠，文明崩塌遗迹，灰暗低饱和色调，生存末日氛围，腐朽建筑与废墟，尘埃与碎石漫天，强烈戏剧光照，疯狂麦克斯美学', 'post-apocalyptic wasteland, ruined crumbling civilization, harsh desaturated color palette, survival atmosphere, decayed architecture, dust and debris, harsh dramatic light, Mad Max aesthetic'],
  ['3d render', '三维CGI渲染，光线追踪全局光照，次表面散射写实质感，HDRI工作室照明，高精度多边形模型，物理渲染流程，Octane或Redshift级别品质，产品级可视化精度', '3D CGI render, ray tracing global illumination, photorealistic subsurface scattering, studio HDRI lighting, high polygon model, physically based rendering, Octane or Redshift quality, product visualization'],
  ['pixel art', '像素艺术风格，16位复古游戏美学，有限色板，清晰硬边像素颗粒，精灵图艺术质感，经典日式RPG视觉风格，等距或横版游戏画面', 'pixel art, 16-bit retro game aesthetic, limited color palette, crisp hard pixels, sprite art style, classic JRPG visual, isometric or side-scroll game art'],
  ['low poly', '低多边形几何艺术，平面三角形切面，极简多边形数量，干净彩色切面组合，现代几何美学，三维折纸风格，抽象数字艺术感', 'low poly geometric art, flat triangular faceted surfaces, minimal polygon count, clean colorful facets, modern geometric aesthetic, 3D origami style, abstract digital art'],
  ['minimalist', '极简主义设计美学，干净无杂乱构图，大量留白呼吸感，简洁几何形态，有限单色色系，包豪斯现代主义，优雅克制的简约美感', 'minimalist design, clean uncluttered composition, generous negative space, simple geometric forms, limited monochromatic palette, modern Bauhaus aesthetic, sophisticated elegant simplicity'],
  ['dreamy', '唯美梦幻美学，奶油色柔虚背景，粉彩柔和色调，空灵发光氛围，浪漫柔光打亮，细腻雾气与光晕，童话魔法质感，软焦梦境感', 'dreamy aesthetic, creamy soft bokeh background, pastel color palette, ethereal glowing atmosphere, romantic soft lighting, delicate haze and glow, fairy tale magical quality, soft focus dreamy'],
];

const byValue = new Map(PRESETS.map(([value, zh, en]) => [value, { zh, en }]));

/**
 * 第一版两个主风格的自动默认词。旧版把「真实人物面部 / human faces / 眼睛皮肤」写进画风，
 * 导致道具和空景也被生成人物。仅当项目保存的文案与旧默认完全一致时才升级，保留用户自定义编辑。
 */
const LEGACY_AUTO_STYLE_PROMPTS = {
  live_action_cinematic: {
    zh: '真人电影感网剧，真人实拍，现实主义的电影表演，自然真实的人物面部、皮肤纹理、发丝与衣料细节，克制细腻的面部微表情，真实可信的场景与服化道，有叙事动机的自然光与实用光源，电影级明暗层次与柔和高光，浅景深，35mm/50mm电影镜头，细腻胶片颗粒，低饱和高级电影调色，真实镜头光学质感，自然运动模糊，高清影视级画质',
    en: 'live-action cinematic web series, photorealistic live-action footage, grounded realistic film performances, real human faces with natural skin texture and subtle micro-expressions, detailed hair and authentic fabric, believable production design, motivated natural and practical lighting, rich cinematic tonal range with soft highlights and deep shadow detail, shallow depth of field, 35mm and 50mm cinema lenses, fine film grain, restrained low-saturation cinematic color grade, authentic lens optics, natural motion blur, high-definition cinema image quality',
  },
  '3d_cartoon_film': {
    zh: '院线级3D卡通动画电影，风格化非写实3D卡通角色，圆润可爱的角色比例与夸张生动的大眼睛表情，柔和次表面散射的卡通皮肤，成束塑形的毛发、精致布料与道具，细腻PBR材质，电影级全局光照、柔和轮廓光与通透体积光，明快而和谐的高级配色，富有想象力的精致场景细节，高级3D动画渲染质感，电影镜头构图与浅景深，流畅的动画电影画面',
    en: 'theatrical 3D cartoon animated feature film, stylized non-photorealistic 3D cartoon characters, appealing rounded proportions, expressive oversized eyes and lively expressions, soft subsurface-scattered cartoon skin, sculpted hair clumps, detailed stylized fabrics and props, refined PBR materials, cinematic global illumination, soft rim light, luminous volumetric atmosphere, vibrant harmonious color palette, richly detailed imaginative environment, high-end 3D animation rendering, cinematic lens composition and shallow depth of field, polished animated movie frame',
  },
};

/**
 * 如项目仍保存着第一版自动默认词，则返回修正后的中英文画风；用户改过的不动。
 * 主要是给 mergeCfgStyleWithDrama 等后端生成入口做无感升级，避免旧 metadata 继续污染提示词。
 */
function upgradeLegacyAutoStylePrompts(styleValue, zhInput, enInput) {
  let zh = (zhInput != null ? String(zhInput) : '').trim();
  let en = (enInput != null ? String(enInput) : '').trim();
  const key = (styleValue != null ? String(styleValue) : '').trim();
  const legacy = LEGACY_AUTO_STYLE_PROMPTS[key];
  const preset = byValue.get(key);
  if (!legacy || !preset) return { zh, en };
  if (zh === legacy.zh) zh = preset.zh;
  if (en === legacy.en) en = preset.en;
  return { zh, en };
}

/**
 * @param {string} legacy dramas.style 或任意待解析串
 * @returns {{ zh: string, en: string } | null} 仅当完全匹配预设 value 时返回
 */
function resolveStylePreset(legacy) {
  const k = (legacy != null ? String(legacy) : '').trim();
  if (!k) return null;
  return byValue.get(k) || null;
}

module.exports = {
  resolveStylePreset,
  upgradeLegacyAutoStylePrompts,
  PRESET_VALUES: [...byValue.keys()],
};
