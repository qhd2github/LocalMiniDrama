'use strict';

/**
 * 全能提示词生成后的必需参考图兜底。
 *
 * LAYOUT_CONTRACT / “上一镜已持有的道具必须延续”只是给模型看的文字规则，模型仍可能漏写。
 * 保存前这里做精确校验：
 * - 角色、道具必须至少在一个「分镜k」正文里出现其 @图片N；
 * - 环境必须在整段文字里出现其 @图片N；
 * 缺失时把一句保持说明补到最后一个分镜行，避免 H3 端把该参考降级为 weak_reference。
 */

const SHOT_LINE_RE = /^\s*分镜\s*\d+\s*[:：]/;
const SHOT_REQUIRED_KINDS = new Set(['角色', '道具']);
const ANYWHERE_REQUIRED_KINDS = new Set(['场景']);
const OFFSCREEN_RE = /(?:画外(?!音)|画面外|镜头外|不在画面|出画|未入画|off[-\s]?screen|off[-\s]?camera|out of frame|not in frame|outside the frame)/i;
const PARTIAL_VISIBLE_RE = /(?:肩线|肩背|一角|边缘|只露|露出|入画|留在画面|仅以|半张脸|半边脸|半身)/;

function splitSpatialClauses(text) {
  return String(text || '')
    .split(/[。；;\n!?！？]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

/**
 * 从 layout_description 中找出「明确画外」的角色/道具槽位。
 * 识别画外、不在画面、off-screen 等；同一句中若同时写“仅以肩线一角留在画面”，
 * 视为部分入画，不能按完全画外处理。
 * @returns {Set<string>} 槽位 tag 集合
 */
function getOffscreenSlotTags(layoutText, slots) {
  const list = Array.isArray(slots) ? slots : [];
  const sentences = splitSpatialClauses(layoutText);
  const out = new Set();
  for (const sentence of sentences) {
    const clauses = sentence
      .split(/[，,]/)
      .map((x) => x.trim())
      .filter(Boolean);
    for (let ci = 0; ci < clauses.length; ci += 1) {
      const clause = clauses[ci];
      for (const slot of list) {
        const name = String(slot && slot.summary || '').trim();
        if (!name || out.has(slot.tag)) continue;
        const at = clause.indexOf(name);
        if (at < 0) continue;
        const tail = clause.slice(at);
        const marker = tail.match(OFFSCREEN_RE);
        // 只有「名字在前、画外在后」才认为该角色/道具本身被标为画外；
        // 像“青铜大钟在画外老贼身后”里的老贼只是位置参照，不应误判为画外。
        if (!marker || (marker.index ?? 0) > name.length + 24) continue;
        // 仅部分入画（例如只露肩线）不能当作完全画外；看本分句后半与紧邻分句。
        const nearby = `${tail.slice(0, 44)} ${clauses[ci + 1] || ''}`;
        if (PARTIAL_VISIBLE_RE.test(nearby)) continue;
        out.add(slot.tag);
      }
    }
  }
  return out;
}

function slotHasTag(text, slot) {
  const n = Number(slot && slot.num);
  if (!Number.isFinite(n) || n <= 0) return false;
  return new RegExp(`@图片${n}(?!\\d)`).test(String(text || ''));
}

function describeMissingGroup(slots) {
  const shotSlots = slots.filter((s) => SHOT_REQUIRED_KINDS.has(s.kind));
  const sceneSlots = slots.filter((s) => ANYWHERE_REQUIRED_KINDS.has(s.kind));
  const parts = [];
  if (shotSlots.length) {
    parts.push(
      `画面中保持 ${shotSlots
        .map((s) => `${s.tag} ${s.summary}${s.kind === '角色' ? '（保持 LAYOUT_CONTRACT 的站位与朝向）' : '（保持 LAYOUT_CONTRACT 的位置与持握状态）'}`)
        .join('、')}`
    );
  }
  if (sceneSlots.length) {
    parts.push(`环境背景持续保持 ${sceneSlots.map((s) => `${s.tag} ${s.summary}`).join('、')}`);
  }
  return parts.join('；');
}

/**
 * @param {string} text 生成/润色后的 universal_segment_text
 * @param {Array<{num:number, tag:string, kind:string, summary:string}>} slots
 * @param {{offscreenTags?: Set<string>|string[]}} [options]
 * @returns {{text:string, added:Array<{tag:string,kind:string,name:string}>, missingShot:any[], missingAny:any[], unrepairable:boolean}}
 */
function repairRequiredUniversalReferences(text, slots, options = {}) {
  const src = String(text || '');
  const list = Array.isArray(slots) ? slots : [];
  const lines = src.split(/\r?\n/);
  const shotLineIndexes = [];
  for (let i = 0; i < lines.length; i++) {
    if (SHOT_LINE_RE.test(lines[i])) shotLineIndexes.push(i);
  }
  const shotText = shotLineIndexes.map((i) => lines[i]).join('\n');

  const offscreenTags = options.offscreenTags instanceof Set
    ? options.offscreenTags
    : new Set(Array.isArray(options.offscreenTags) ? options.offscreenTags : []);
  const requiredShotSlots = list.filter((s) => SHOT_REQUIRED_KINDS.has(s.kind) && !offscreenTags.has(s.tag));
  const requiredAnywhereSlots = list.filter((s) => ANYWHERE_REQUIRED_KINDS.has(s.kind) && !offscreenTags.has(s.tag));
  const missingShot = requiredShotSlots.filter((s) => !slotHasTag(shotText, s));
  const missingAny = requiredAnywhereSlots.filter((s) => !slotHasTag(src, s));

  if (!missingShot.length && !missingAny.length) {
    return { text: src, added: [], missingShot: [], missingAny: [], unrepairable: false };
  }
  if (!shotLineIndexes.length) {
    return { text: src, added: [], missingShot, missingAny, unrepairable: true };
  }

  const allMissing = [...missingShot, ...missingAny];
  const clause = `${describeMissingGroup(allMissing)}。`;
  const lastIndex = shotLineIndexes[shotLineIndexes.length - 1];
  const base = lines[lastIndex].replace(/\s+$/, '');
  lines[lastIndex] = `${base}${/[。！？.!?]$/.test(base) ? '' : '。'}${clause}`;

  return {
    text: lines.join('\n'),
    added: allMissing.map((s) => ({ tag: s.tag, kind: s.kind, name: s.summary })),
    missingShot: [],
    missingAny: [],
    unrepairable: false,
  };
}

module.exports = { getOffscreenSlotTags, repairRequiredUniversalReferences };
