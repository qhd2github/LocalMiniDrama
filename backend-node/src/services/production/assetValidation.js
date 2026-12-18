const { analyzeScript, META_SPEAKERS } = require('./scriptAnalysis');

function clean(value) {
  return String(value || '').trim();
}

function comparable(value) {
  return clean(value).replace(/\s+/g, '').toLowerCase();
}

/**
 * 资产提取后的确定性校验：
 * - 剧本里说话/入画的有名角色是否都被提取为角色资产；
 * - 场头地点是否都能映射到场景资产；
 * - 多个场景地点是否只是同一地点的不同局部（给出合并提示）。
 *
 * 这里只产生软告警；是否接受由资产审批门决定。
 */
function validateExtractedAssets(scriptText, assets = {}) {
  const characters = Array.isArray(assets.characters) ? assets.characters : [];
  const scenes = Array.isArray(assets.scenes) ? assets.scenes : [];
  const analysis = analyzeScript(scriptText);
  const warnings = [];

  const characterNames = new Set(characters.map((item) => clean(item.name)).filter(Boolean));
  const requiredNames = analysis.required_character_names
    .map(clean)
    .filter((name) => name && !META_SPEAKERS.has(name.toLowerCase()));
  const missingCharacters = [...new Set(requiredNames.filter((name) => !characterNames.has(name)))];
  if (missingCharacters.length > 0) {
    warnings.push({
      code: 'ASSET_MISSING_CHARACTER',
      message: `剧本中说话或列入人物行的角色未被提取：${missingCharacters.join('、')}`,
      names: missingCharacters,
    });
  }

  const sceneLocations = scenes.map((item) => clean(item.location)).filter(Boolean);
  const sceneLocationSet = new Set(sceneLocations);
  const missingSceneLocations = [];
  for (const scene of analysis.scenes) {
    const location = clean(scene.location);
    if (!location) continue;
    if (!sceneLocationSet.has(location) && !missingSceneLocations.includes(location)) {
      missingSceneLocations.push(location);
    }
  }
  if (missingSceneLocations.length > 0) {
    warnings.push({
      code: 'ASSET_MISSING_SCENE',
      message: `剧本场头地点未提取为场景：${missingSceneLocations.join('、')}`,
      locations: missingSceneLocations,
    });
  }

  // 提取模型可能把同一地点/时间拆成多条完全重复的场景；前缀合并规则抓不到这种精确重复。
  const duplicateMap = new Map();
  for (const scene of scenes) {
    const location = clean(scene.location);
    const time = clean(scene.time);
    const key = `${comparable(location)}|${comparable(time)}`;
    if (!comparable(location)) continue;
    if (!duplicateMap.has(key)) duplicateMap.set(key, { location, time, ids: [] });
    duplicateMap.get(key).ids.push(scene.id ?? null);
  }
  const duplicateScenes = [...duplicateMap.values()].filter((item) => item.ids.length > 1);
  for (const item of duplicateScenes) {
    warnings.push({
      code: 'ASSET_DUPLICATE_SCENE',
      message: `场景资产重复 ${item.ids.length} 条：${item.location}${item.time ? `（${item.time}）` : ''}`,
      location: item.location,
      time: item.time,
      scene_ids: item.ids,
    });
  }

  const originalByKey = new Map();
  for (const location of sceneLocations) {
    const key = comparable(location);
    if (key && !originalByKey.has(key)) originalByKey.set(key, location);
  }
  const keys = [...originalByKey.keys()].sort((a, b) => a.length - b.length);
  const consumed = new Set();
  const overlapGroups = [];
  for (const baseKey of keys) {
    if (consumed.has(baseKey)) continue;
    const variants = keys.filter((key) => key !== baseKey && key.startsWith(baseKey));
    if (variants.length === 0) continue;
    variants.forEach((key) => consumed.add(key));
    const locations = [baseKey, ...variants].map((key) => originalByKey.get(key));
    overlapGroups.push(locations);
    warnings.push({
      code: 'ASSET_SCENE_LOCATION_OVERLAP',
      message: `场景地点疑似同一空间的不同局部：${locations.join('、')}；请确认是否应合并为可复用场景`,
      locations,
    });
  }

  return {
    warnings,
    analysis,
    missing_characters: missingCharacters,
    missing_scene_locations: missingSceneLocations,
    duplicate_scenes: duplicateScenes,
    scene_location_overlaps: overlapGroups,
  };
}

module.exports = { validateExtractedAssets };
