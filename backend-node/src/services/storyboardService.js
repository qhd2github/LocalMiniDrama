// 分镜：create, update, delete；帧提示词 get/save
const sceneDefaults = require('../utils/storyboardSceneDefaults');

/**
 * 将分镜勾选的角色（dramas.characters 表 id）同步到 storyboard_characters（角色库 id），
 * 便于帧提示词与图生参考图与 UI 一致；按角色名匹配本剧或全局角色库。
 */
function parseDramaCharacterIds(charactersValue) {
  if (charactersValue === undefined || charactersValue === null) return null;
  if (Array.isArray(charactersValue)) {
    return charactersValue
      .map((x) => Number(typeof x === 'object' && x != null ? x.id : x))
      .filter((n) => Number.isFinite(n));
  }
  if (typeof charactersValue === 'string') {
    try {
      const arr = JSON.parse(charactersValue);
      if (!Array.isArray(arr)) return [];
      return arr
        .map((x) => Number(typeof x === 'object' && x != null ? x.id : x))
        .filter((n) => Number.isFinite(n));
    } catch (_) {
      return [];
    }
  }
  return [];
}

function syncStoryboardCharacterLinks(db, storyboardId, dramaCharacterIds) {
  const sid = Number(storyboardId);
  db.prepare('DELETE FROM storyboard_characters WHERE storyboard_id = ?').run(sid);
  const ids = Array.isArray(dramaCharacterIds) ? dramaCharacterIds.map((n) => Number(n)).filter((n) => Number.isFinite(n)) : [];
  if (ids.length === 0) return;
  const sb = db.prepare(
    `SELECT e.drama_id FROM storyboards s JOIN episodes e ON e.id = s.episode_id WHERE s.id = ? AND s.deleted_at IS NULL`
  ).get(sid);
  const dramaId = sb?.drama_id != null ? Number(sb.drama_id) : null;
  const now = new Date().toISOString();
  const ins = db.prepare('INSERT OR IGNORE INTO storyboard_characters (storyboard_id, character_id, created_at) VALUES (?, ?, ?)');
  for (const cid of ids.slice(0, 20)) {
    const crow = db.prepare('SELECT name FROM characters WHERE id = ? AND deleted_at IS NULL').get(cid);
    const name = (crow?.name || '').trim();
    if (!name) continue;
    let lib = null;
    if (dramaId) {
      lib = db.prepare(
        'SELECT id FROM character_libraries WHERE deleted_at IS NULL AND drama_id = ? AND TRIM(name) = ? LIMIT 1'
      ).get(dramaId, name);
    }
    if (!lib) {
      lib = db.prepare(
        'SELECT id FROM character_libraries WHERE deleted_at IS NULL AND drama_id IS NULL AND TRIM(name) = ? LIMIT 1'
      ).get(name);
    }
    if (lib) ins.run(sid, lib.id, now);
  }
}

function createStoryboard(db, log, req) {
  const now = new Date().toISOString();
  const episodeId = Number(req.episode_id);
  const num = Number(req.storyboard_number ?? 0) || 0;
  // 新分镜默认参考上一分镜画面；场次第一镜在插入后单独改为默认关闭。
  const hasExplicitLink = req.link_tail_prev !== undefined && req.link_tail_prev !== null;
  const linkTailPrev = !hasExplicitLink
    ? 1
    : (Number(req.link_tail_prev) === 1 ? 1 : 0);
  const groupIndex = req.shot_group_index != null && Number.isFinite(Number(req.shot_group_index))
    ? Number(req.shot_group_index)
    : null;
  const info = db.prepare(
    `INSERT INTO storyboards (episode_id, scene_id, storyboard_number, title, description, location, time, duration, dialogue, action, result, atmosphere, image_prompt, video_prompt, episode_scene_id, shot_group_index, shot_group_title, link_tail_prev, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
  ).run(
    episodeId,
    req.scene_id ?? null,
    num,
    req.title ?? null,
    req.description ?? null,
    req.location ?? null,
    req.time ?? null,
    req.duration ?? 0,
    req.dialogue ?? null,
    req.action ?? null,
    req.result ?? null,
    req.atmosphere ?? null,
    req.image_prompt ?? null,
    req.video_prompt ?? null,
    req.episode_scene_id != null ? Number(req.episode_scene_id) : null,
    groupIndex,
    req.shot_group_title ?? null,
    linkTailPrev,
    now,
    now
  );
  if (!hasExplicitLink && req.episode_scene_id != null) {
    sceneDefaults.applySceneFirstLinkDefaultForRow(db, info.lastInsertRowid, now);
  }
  log.info('Storyboard created', { id: info.lastInsertRowid, episode_id: episodeId });
  return getStoryboardById(db, info.lastInsertRowid);
}

function updateStoryboard(db, log, id, req) {
  const row = db.prepare('SELECT id, universal_segment_text FROM storyboards WHERE id = ? AND deleted_at IS NULL').get(Number(id));
  if (!row) return null;
  const allowed = ['title', 'description', 'location', 'time', 'duration', 'dialogue', 'narration', 'action', 'result', 'atmosphere', 'image_prompt', 'polished_prompt', 'video_prompt', 'scene_id', 'characters', 'composed_image', 'image_url', 'local_path', 'main_panel_idx', 'video_url', 'audio_local_path', 'narration_audio_local_path', 'status', 'shot_type', 'angle', 'angle_h', 'angle_v', 'angle_s', 'movement', 'segment_index', 'segment_title', 'episode_scene_id', 'shot_group_index', 'shot_group_title', 'creation_mode', 'universal_segment_text', 'layout_description', 'h3_prompt_override', 'first_frame_image_id', 'last_frame_image_id', 'last_frame_image_url', 'last_frame_local_path', 'link_tail_prev', 'allow_multi_beat'];
  const updates = [];
  const params = [];
  // 前端可能传 character_ids，与 characters 统一：存为 JSON 字符串
  const charactersValue = req.character_ids !== undefined ? req.character_ids : req.characters;
  let parsedDramaCharIdsForSync = null;
  if (charactersValue !== undefined) {
    updates.push('characters = ?');
    const jsonStr = Array.isArray(charactersValue) ? JSON.stringify(charactersValue) : (typeof charactersValue === 'string' ? charactersValue : '[]');
    params.push(jsonStr);
    parsedDramaCharIdsForSync = parseDramaCharacterIds(charactersValue) ?? [];
  }
  for (const key of allowed) {
    if (key === 'characters') continue;
    if (req[key] !== undefined) {
      updates.push(key + ' = ?');
      const val = req[key];
      params.push(val);
    }
  }
  if (updates.length === 0 && req.prop_ids === undefined) return getStoryboardById(db, id);
  if (updates.length > 0) {
    params.push(new Date().toISOString(), id);
    db.prepare('UPDATE storyboards SET ' + updates.join(', ') + ', updated_at = ? WHERE id = ?').run(...params);
  }
  // 角色勾选变更：只同步 storyboard_characters，不删除 frame_prompts。
  // 用户手动保存的首/尾帧提示词应保留；图生时 framePromptSanitize 会按当前勾选剔除未出场角色名。
  if (parsedDramaCharIdsForSync !== null) {
    try {
      syncStoryboardCharacterLinks(db, id, parsedDramaCharIdsForSync);
    } catch (e) {
      log.warn('syncStoryboardCharacterLinks failed', { id, message: e.message });
    }
  }
  // 道具关联：写入 storyboard_props 表
  if (req.prop_ids !== undefined) {
    const propIds = Array.isArray(req.prop_ids) ? req.prop_ids : [];
    db.prepare('DELETE FROM storyboard_props WHERE storyboard_id = ?').run(Number(id));
    const ins = db.prepare('INSERT OR IGNORE INTO storyboard_props (storyboard_id, prop_id) VALUES (?, ?)');
    for (const pid of propIds) ins.run(Number(id), Number(pid));
  }
  // 把镜头挂到场次时，如果它成为该场次第一镜，则默认关闭参考上一分镜画面；
  // 显式同时传 link_tail_prev 时尊重调用方。
  if (
    Object.prototype.hasOwnProperty.call(req || {}, 'episode_scene_id')
    && !Object.prototype.hasOwnProperty.call(req || {}, 'link_tail_prev')
  ) {
    sceneDefaults.applySceneFirstLinkDefaultForRow(db, id, new Date().toISOString());
  }
  // 手工改写全能文案后，按当前参考槽位刷新快照；清空文案则清除快照
  if (Object.prototype.hasOwnProperty.call(req || {}, 'universal_segment_text')) {
    try {
      const newText = req.universal_segment_text != null ? String(req.universal_segment_text).trim() : '';
      const oldText = row.universal_segment_text != null ? String(row.universal_segment_text).trim() : '';
      if (!newText) {
        db.prepare('UPDATE storyboards SET universal_slot_snapshot = NULL WHERE id = ?').run(Number(id));
      } else if (newText !== oldText) {
        // 只有文案确实变了才刷新快照；仅仅随表单回传旧文案时保留旧快照，继续能检测槽位漂移
        const { buildUniversalSegmentUserPromptBundle } = require('./universalSegmentPromptBundle');
        const { writeUniversalSlotSnapshot } = require('./universalPromptBinding');
        const built = buildUniversalSegmentUserPromptBundle(db, id, { force_without_reference_images: true }, {});
        if (built && built.ok) writeUniversalSlotSnapshot(db, id, built.slots);
      }
    } catch (_) {}
  }
  log.info('Storyboard updated', { id });
  // 全能文案 / H3 覆盖 / 时长变化 → 后台重算英文提示词缓存
  const touchedH3 = ['universal_segment_text', 'h3_prompt_override', 'duration'].some((k) =>
    Object.prototype.hasOwnProperty.call(req || {}, k)
  );
  if (touchedH3) {
    setImmediate(async () => {
      try {
        const videoClient = require('./videoClient');
        if (req && Object.prototype.hasOwnProperty.call(req, 'h3_prompt_override')) {
          videoClient.clearH3PromptCache(db, id);
        }
        await videoClient.refreshH3EnglishCache(db, log, id, {});
      } catch (e) {
        if (log && log.warn) log.warn('[H3] 英文提示词缓存刷新失败', { storyboard_id: id, error: e.message });
      }
    });
  }
  return getStoryboardById(db, id);
}

function deleteStoryboard(db, log, id) {
  const now = new Date().toISOString();
  let wasSceneFirst = false;
  let deletedSceneId = null;
  try {
    const row = db.prepare(
      'SELECT episode_scene_id FROM storyboards WHERE id = ? AND deleted_at IS NULL'
    ).get(Number(id));
    if (row && row.episode_scene_id != null) {
      deletedSceneId = row.episode_scene_id;
      const first = sceneDefaults.getFirstStoryboardOfScene(db, deletedSceneId);
      wasSceneFirst = !!(first && Number(first.id) === Number(id));
    }
  } catch (_) {}
  const result = db.prepare('UPDATE storyboards SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL').run(now, Number(id));
  if (result.changes === 0) return false;
  if (wasSceneFirst) {
    sceneDefaults.resetSceneFirstLinkAfterDelete(db, deletedSceneId, now);
  }
  log.info('Storyboard deleted', { id });
  return true;
}

function getStoryboardById(db, id) {
  const r = db.prepare('SELECT * FROM storyboards WHERE id = ? AND deleted_at IS NULL').get(Number(id));
  if (!r) return null;
  let characters = [];
  if (r.characters) {
    if (typeof r.characters === 'string') {
      try { characters = JSON.parse(r.characters); } catch (_) {}
    } else if (Array.isArray(r.characters)) characters = r.characters;
  }
  let propIds = [];
  try {
    const propLinks = db.prepare('SELECT prop_id FROM storyboard_props WHERE storyboard_id = ?').all(Number(id));
    propIds = propLinks.map((p) => p.prop_id);
  } catch (_) {}
  return {
    id: r.id,
    episode_id: r.episode_id,
    scene_id: r.scene_id,
    storyboard_number: r.storyboard_number,
    title: r.title,
    description: r.description,
    location: r.location,
    time: r.time,
    duration: r.duration ?? 0,
    dialogue: r.dialogue,
    narration: r.narration ?? null,
    action: r.action,
    result: r.result ?? null,
    atmosphere: r.atmosphere,
    emotion: r.emotion ?? null,
    emotion_intensity: r.emotion_intensity ?? null,
    image_prompt: r.image_prompt,
    polished_prompt: r.polished_prompt ?? null,
    video_prompt: r.video_prompt,
    shot_type: r.shot_type,
    angle: r.angle,
    angle_h: r.angle_h ?? null,
    angle_v: r.angle_v ?? null,
    angle_s: r.angle_s ?? null,
    movement: r.movement,
    segment_index: r.segment_index ?? 0,
    segment_title: r.segment_title ?? null,
    episode_scene_id: r.episode_scene_id != null ? Number(r.episode_scene_id) : null,
    shot_group_index: r.shot_group_index != null ? Number(r.shot_group_index) : null,
    shot_group_title: r.shot_group_title ?? null,
    creation_mode: r.creation_mode === 'universal' ? 'universal' : 'classic',
    link_tail_prev: Number(r.link_tail_prev) === 1 ? 1 : 0,
    allow_multi_beat: Number(r.allow_multi_beat) === 1 ? 1 : 0,
    universal_segment_text: r.universal_segment_text ?? null,
    h3_prompt_override: r.h3_prompt_override ?? null,
    layout_description: r.layout_description ?? null,
    first_frame_image_id: r.first_frame_image_id ?? null,
    last_frame_image_id: r.last_frame_image_id ?? null,
    last_frame_image_url: r.last_frame_image_url ?? null,
    last_frame_local_path: r.last_frame_local_path ?? null,
    characters,
    prop_ids: propIds,
    composed_image: r.composed_image,
    image_url: r.image_url ?? null,
    local_path: r.local_path ?? null,
    main_panel_idx: r.main_panel_idx != null ? Number(r.main_panel_idx) : null,
    video_url: r.video_url,
    audio_local_path: r.audio_local_path ?? null,
    narration_audio_local_path: r.narration_audio_local_path ?? null,
    status: r.status || 'pending',
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

function getFramePrompts(db, storyboardId) {
  const rows = db.prepare(
    'SELECT * FROM frame_prompts WHERE storyboard_id = ? ORDER BY created_at ASC'
  ).all(Number(storyboardId));
  return rows.map((r) => ({
    id: r.id,
    storyboard_id: r.storyboard_id,
    frame_type: r.frame_type,
    prompt: r.prompt,
    description: r.description,
    layout: r.layout,
    created_at: r.created_at,
    updated_at: r.updated_at,
  }));
}

function saveFramePrompt(db, log, storyboardId, frameType, prompt, description, layout) {
  const now = new Date().toISOString();
  const existing = db.prepare('SELECT id FROM frame_prompts WHERE storyboard_id = ? AND frame_type = ?').get(Number(storyboardId), frameType);
  if (existing) {
    db.prepare('UPDATE frame_prompts SET prompt = ?, description = ?, layout = ?, updated_at = ? WHERE id = ?').run(
      prompt,
      description ?? null,
      layout ?? null,
      now,
      existing.id
    );
    return getFramePrompts(db, storyboardId);
  }
  db.prepare(
    `INSERT INTO frame_prompts (storyboard_id, frame_type, prompt, description, layout, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(Number(storyboardId), frameType, prompt, description ?? null, layout ?? null, now, now);
  log.info('Frame prompt saved', { storyboard_id: storyboardId, frame_type: frameType });
  return getFramePrompts(db, storyboardId);
}

/** 在指定分镜前插入一个空白分镜：先把同 episode 中 number >= target 的全部 +1，再创建新分镜 */
function insertBeforeStoryboard(db, log, targetId) {
  const target = db.prepare(
    'SELECT id, episode_id, storyboard_number, segment_index, segment_title, episode_scene_id, shot_group_index, shot_group_title FROM storyboards WHERE id = ? AND deleted_at IS NULL'
  ).get(Number(targetId));
  if (!target) return null;

  db.prepare(
    'UPDATE storyboards SET storyboard_number = storyboard_number + 1, updated_at = ? WHERE episode_id = ? AND storyboard_number >= ? AND deleted_at IS NULL'
  ).run(new Date().toISOString(), target.episode_id, target.storyboard_number);

  const now = new Date().toISOString();
  const info = db.prepare(
    `INSERT INTO storyboards (episode_id, storyboard_number, segment_index, segment_title, episode_scene_id, shot_group_index, shot_group_title, link_tail_prev, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'pending', ?, ?)`
  ).run(
    target.episode_id,
    target.storyboard_number,
    target.segment_index ?? null,
    target.segment_title ?? null,
    target.episode_scene_id ?? null,
    target.shot_group_index ?? null,
    target.shot_group_title ?? null,
    now,
    now
  );
  if (target.episode_scene_id != null) {
    sceneDefaults.applySceneFirstLinkDefaultForRow(db, info.lastInsertRowid, now);
  }

  log.info('Storyboard inserted before', { new_id: info.lastInsertRowid, before_id: targetId });
  return getStoryboardById(db, info.lastInsertRowid);
}

module.exports = {
  createStoryboard,
  insertBeforeStoryboard,
  updateStoryboard,
  deleteStoryboard,
  getStoryboardById,
  getFramePrompts,
  saveFramePrompt,
};
