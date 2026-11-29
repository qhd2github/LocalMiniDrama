'use strict';

/**
 * 中文服装描述 → 英文服装描述（纯文生图首图用）。
 *
 * 为什么需要：Flux / Qwen 系（如 Krea2）虽然是「中文友好」模型，但实测正文里的中文服装短语
 * （「穿厚实棉袄」）会被直接忽略 —— 出图是裸体；而同一句里的英文（full body / feet in shoes /
 * plain background）全都遵守了。所以服装必须给英文，放在提示词最前面。
 *
 * 另外 Flux 系工作流没有 negative 节点，裸体负向词全部失效，正向描述是唯一手段。
 */

const COLOR_MAP = [
  [/深蓝|藏青/, 'navy'],
  [/浅蓝/, 'light blue'],
  [/深灰/, 'dark gray'],
  [/浅灰/, 'light gray'],
  [/深青/, 'dark teal'],
  [/深红|酒红/, 'dark red'],
  [/深绿|墨绿/, 'dark green'],
  [/深棕|棕褐/, 'brown'],
  [/黑色|玄色/, 'black'],
  [/白色|素白/, 'white'],
  [/灰色|青灰/, 'gray'],
  [/红色|朱红/, 'red'],
  [/绿色|青色/, 'green'],
  [/蓝色/, 'blue'],
  [/黄色|杏色/, 'yellow'],
  [/米色|月白|素色/, 'off-white'],
  [/深色/, 'dark'],
  [/浅色/, 'light'],
  [/金色/, 'gold'],
  [/银色/, 'silver'],
  [/紫色/, 'purple'],
];

const GARMENT_MAP = [
  [/棉袄|棉衣|棉袍/, 'padded cotton jacket'],
  [/襁褓/, 'cotton swaddling blanket'],
  [/官袍|锦袍|长袍|袍/, 'long traditional robe'],
  [/长衫|短衫/, 'traditional long shirt'],
  [/布衣|粗布/, 'coarse cloth garments'],
  [/铠甲|盔甲/, 'armor'],
  [/斗篷|披风/, 'cloak'],
  [/连衣裙/, 'dress'],
  [/长裙|短裙|裙子|裙/, 'skirt'],
  [/西装/, 'suit'],
  [/校服/, 'school uniform'],
  [/制服/, 'uniform'],
  [/礼服/, 'formal gown'],
  [/婚纱/, 'wedding dress'],
  [/衬衫|衬衣/, 'shirt'],
  [/毛衣|针织外套|针织/, 'knit sweater'],
  [/外套|大衣|风衣|夹克/, 'jacket'],
  [/卫衣/, 'hoodie'],
  [/马甲|背心/, 'vest'],
  [/T恤|t恤/, 't-shirt'],
  [/牛仔裤/, 'jeans'],
  [/长裤|裤子|裤/, 'trousers'],
  [/短裤/, 'shorts'],
  [/高跟鞋/, 'high heels'],
  [/运动鞋/, 'sneakers'],
  [/靴/, 'boots'],
  [/布鞋|鞋/, 'shoes'],
  [/袜/, 'socks'],
  [/围巾/, 'scarf'],
  [/腰带/, 'belt'],
  [/帽/, 'hat'],
  [/耳饰|耳环/, 'earrings'],
  [/项链/, 'necklace'],
  [/腕表|手表/, 'wristwatch'],
];

/** 拆成「上衣 / 下装 / 鞋」等片段，避免颜色张冠李戴 */
function splitClauses(text) {
  return String(text || '')
    .split(/[，,。；;、]|与|和|及|以及/)
    .map((x) => x.trim())
    .filter(Boolean);
}

function clauseToEnglish(clause) {
  const garments = [];
  for (const [re, en] of GARMENT_MAP) {
    if (re.test(clause) && !garments.includes(en)) garments.push(en);
  }
  if (!garments.length) return '';
  let color = '';
  for (const [re, en] of COLOR_MAP) {
    if (re.test(clause)) { color = en; break; }
  }
  return garments.map((g) => (color ? `${color} ${g}` : g)).join(' and ');
}

/**
 * 中文服装文本 → 英文服装短语（永远不会返回空串）
 * @param {string} clothingText
 * @returns {{ en: string, matched: boolean }}
 */
function clothingToEnglish(clothingText) {
  const clauses = splitClauses(clothingText);
  const parts = [];
  for (const c of clauses) {
    const en = clauseToEnglish(c);
    if (en && !parts.includes(en)) parts.push(en);
  }
  if (!parts.length) {
    return { en: 'simple modest everyday clothes, a long-sleeve top, trousers and shoes', matched: false };
  }
  return { en: parts.join(', '), matched: true };
}

module.exports = { clothingToEnglish, clauseToEnglish };
