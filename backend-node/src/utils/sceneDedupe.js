'use strict';

/** 「片刻后 / 紧接 / 稍后」是叙事相对时间，不是独立场景；只保留实际时段作为场景时间。 */
const RELATIVE_TIME_RE = /^(片刻后|片刻之后|紧接|紧接着|紧接上|稍后|随后|不久后|之后|同一时刻|同一时间|同时|转场后|过了一会|过了一会儿)$/;

/**
 * 同地点归一化：去空白、标点、全半角差异、状态括号（如「范氏旧宅院中（钟裂开）」）。
 * 不能把「院墙外」和「院中」合并；这里只去掉状态/格式噪音，不改地点本身。
 */
function normalizeSceneLocationKey(location) {
  return String(location || '')
    .normalize('NFKC')
    .trim()
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/^(内景|外景)[·•:：\s-]*/g, '')
    .replace(/[\s·•,，。.、:：；;!！?？"'“”‘’【】\[\]（）()—–_\-]/g, '')
    .toLowerCase();
}

function isRelativeSceneTime(time) {
  return RELATIVE_TIME_RE.test(String(time || '').trim());
}

/**
 * 场景提取结果兜底去重：同一个地点默认只保留一条，不因剧本里的相对时间推移、
 * 道具损坏/状态变化或机位切换生成多个场景。保留第一条（通常是该地点最早、最完整的空镜），
 * 若第一条是「片刻后」等相对时间，则用后续同地点记录中的实际时段补上。
 *
 * @param {Array<{location:string,time?:string,prompt?:string}>} scenes
 * @returns {Array<object>}
 */
function dedupeScenesByLocation(scenes) {
  const result = [];
  const byLocation = new Map();
  for (const raw of Array.isArray(scenes) ? scenes : []) {
    const item = raw && typeof raw === 'object' ? { ...raw } : {};
    const key = normalizeSceneLocationKey(item.location);
    if (!key) {
      result.push(item);
      continue;
    }
    if (!byLocation.has(key)) {
      byLocation.set(key, item);
      result.push(item);
      continue;
    }
    const kept = byLocation.get(key);
    const incomingTime = String(item.time || '').trim();
    if ((!String(kept.time || '').trim() || isRelativeSceneTime(kept.time))
      && incomingTime && !isRelativeSceneTime(incomingTime)) {
      kept.time = incomingTime;
    }
  }
  return result;
}

module.exports = {
  RELATIVE_TIME_RE,
  normalizeSceneLocationKey,
  isRelativeSceneTime,
  dedupeScenesByLocation,
};
