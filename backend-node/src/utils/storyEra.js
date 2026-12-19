'use strict';

/**
 * 故事时代背景识别：画风只是一层摄影/渲染语言，建筑、器物、服饰必须跟随故事发生的时代。
 * 这里用「显式故事风格 > 剧本关键词」的保守规则识别，规则识别不出时返回 unknown（不硬套）。
 */
const ERA = {
  ANCIENT_CHINA: 'ancient_china',
  MODERN_CONTEMPORARY: 'modern_contemporary',
  FANTASY: 'fantasy',
  UNKNOWN: 'unknown',
};

const ANCIENT_WORDS = /古代|古装|古风|王朝|皇帝|皇上|陛下|太子|王爷|侯爷|公主|衙门|县太爷|知府|县令|县衙|江湖|客栈|镖局|书院|科举|秀才|员外|府邸|宫殿|御膳|青铜|铜钱|银两|长袍|汉服|丫鬟|小厮|朕|草民|惊堂木|公堂|朝代|大唐|大宋|大明|大清|秦朝|汉朝|唐朝|宋朝|元朝|明朝|清朝|春秋|战国|皇宫|后宫|驿站|马车|轿子|官差|捕快|掌柜|小二|仙子|修仙|灵力|法术|妖魔/g;
const MODERN_WORDS = /手机|电脑|微信|抖音|直播|互联网|公司|总裁|办公室|咖啡厅|西装|汽车|高铁|地铁|飞机|公寓|电梯|电灯|电话|视频通话|朋友圈|微博|空调|冰箱|外卖|快递|公交|出租车|笔记本|平板|耳机|联网|APP|App|app/g;

function countDistinct(text, re) {
  const hits = String(text || '').match(re);
  return hits ? new Set(hits).size : 0;
}

/**
 * @param {string} scriptContent
 * @param {{ storyStyle?: string, metadata?: object }} options
 * @returns {'ancient_china'|'modern_contemporary'|'fantasy'|'unknown'}
 */
function detectStoryEra(scriptContent, options = {}) {
  const meta = options.metadata && typeof options.metadata === 'object' ? options.metadata : {};
  const declared = String(meta.story_era || '').trim().toLowerCase();
  if (Object.values(ERA).includes(declared) && declared !== ERA.UNKNOWN) return declared;

  const storyStyle = String(options.storyStyle || meta.story_style || '').trim().toLowerCase();
  if (storyStyle === 'ancient') return ERA.ANCIENT_CHINA;
  if (storyStyle === 'modern' || storyStyle === 'daily') return ERA.MODERN_CONTEMPORARY;

  const text = String(scriptContent || '');
  const ancient = countDistinct(text, ANCIENT_WORDS);
  const modern = countDistinct(text, MODERN_WORDS);
  if (ancient > modern && ancient > 0) return ERA.ANCIENT_CHINA;
  if (modern > ancient && modern > 0) return ERA.MODERN_CONTEMPORARY;
  if (storyStyle === 'fantasy') return ERA.FANTASY;
  return ERA.UNKNOWN;
}

const ERA_GUIDANCE = {
  [ERA.ANCIENT_CHINA]: {
    zh: '【时代背景锁定：中国古代】故事发生在中国古代。建筑、门窗、屋顶、家具、器物、服饰与环境设施必须遵循中国古代形制：木构梁柱、青砖黛瓦、飞檐斗拱或古旧木构、古式木门窗、青石或夯土地面、古旧砖墙与庭院形制；严禁现代建筑、玻璃幕墙、现代门窗、电灯电线、电器和现代家具标识。',
    en: '[PERIOD LOCK: ANCIENT CHINA] The story is set in ancient China. Architecture, doors, windows, roofs, furniture, objects, costume and fixtures must follow historical Chinese forms: timber beams and columns, grey brick and dark roof tiles, upturned eaves and dougong brackets, old timber doors and windows, bluestone or rammed-earth paving, aged courtyard brickwork. STRICTLY NO modern buildings, glass curtain walls, modern doors/windows, electric lights, wiring, appliances, modern furniture or modern signage.',
  },
  [ERA.MODERN_CONTEMPORARY]: {
    zh: '【时代背景锁定：现代】故事发生在现代都市或当代生活场景。建筑、室内、家具、器物、服饰与环境设施必须符合现代生活，合理使用现代材质与设施；不要出现古代宫殿、古装建筑或不合时代的器物。',
    en: '[PERIOD LOCK: MODERN CONTEMPORARY] The story is set in the modern era. Architecture, interiors, furniture, objects, costume and fixtures must fit contemporary life, using plausible modern materials and facilities. Do NOT include ancient palaces, historical architecture, or anachronistic objects.',
  },
  [ERA.FANTASY]: {
    zh: '【时代背景锁定：架空奇幻】故事为架空奇幻世界观。建筑、器物与场景设计要有统一自洽的幻想世界体系，保持前后设定一致，不要擅自混入其他时代或现代都市元素。',
    en: '[PERIOD LOCK: SECONDARY-WORLD FANTASY] The story uses an original fantasy world. Architecture, objects and environments must belong to one coherent fantasy design system and stay consistent; do not mix in unrelated eras or modern urban elements.',
  },
};

function getStoryEraGuidance(eraKey, lang = 'zh') {
  const entry = ERA_GUIDANCE[eraKey];
  if (!entry) return '';
  return lang === 'en' ? entry.en : entry.zh;
}

function getStoryEraLabel(eraKey) {
  return {
    [ERA.ANCIENT_CHINA]: '中国古代',
    [ERA.MODERN_CONTEMPORARY]: '现代',
    [ERA.FANTASY]: '架空奇幻',
    [ERA.UNKNOWN]: '未识别',
  }[eraKey] || '未识别';
}

module.exports = {
  ERA,
  detectStoryEra,
  getStoryEraGuidance,
  getStoryEraLabel,
};
