'use strict';

/**
 * 场景去重键：同一「地点 + 时间」只应生成一个可复用背景。
 * 这里只做展示值之外的规范化（空白、中点、大小写），不改写入库的原文。
 */
function normalizeSceneLocation(value) {
  return String(value || '')
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[\s·•・．.]+/g, '');
}

function normalizeSceneTime(value) {
  return String(value || '')
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '');
}

function sceneDedupKey(scene) {
  return `${normalizeSceneLocation(scene?.location)}|||${normalizeSceneTime(scene?.time)}`;
}

/**
 * 模型有时会把同一地点+时间的多个「场」拆成多条场景（并各自写入门闩、纸灰、断簪等
 * 某一场的临时状态）。这里按出现顺序只保留第一条，作为可复用背景基底。
 * 地点和时间都为空的条目不做合并，避免把信息缺失的不同场景误吞。
 */
function dedupeScenesByLocationTime(items) {
  const list = Array.isArray(items) ? items : [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const location = normalizeSceneLocation(item?.location);
    const time = normalizeSceneTime(item?.time);
    if (!location && !time) {
      out.push(item);
      continue;
    }
    const key = `${location}|||${time}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

module.exports = {
  normalizeSceneLocation,
  normalizeSceneTime,
  sceneDedupKey,
  dedupeScenesByLocationTime,
};
