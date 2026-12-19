'use strict';

/**
 * 叙事场次的首镜默认不参考上一分镜画面（避免从上一场次尾帧串场）。
 * 只处理「默认值」，用户显式开启的镜头不会被这里的查询误改；调用方只在新建/重排/删除首镜时调用。
 */

function getFirstStoryboardOfScene(db, episodeSceneId) {
  if (episodeSceneId == null) return null;
  return db.prepare(
    `SELECT id, episode_id, storyboard_number, episode_scene_id, link_tail_prev
     FROM storyboards
     WHERE episode_scene_id = ? AND deleted_at IS NULL
     ORDER BY storyboard_number ASC, id ASC
     LIMIT 1`
  ).get(Number(episodeSceneId)) || null;
}

function setLinkTailPrevOff(db, row, now) {
  if (!row) return false;
  if (row.link_tail_prev != null && Number(row.link_tail_prev) === 0) return false;
  db.prepare('UPDATE storyboards SET link_tail_prev = 0, updated_at = ? WHERE id = ?').run(now, Number(row.id));
  return true;
}

/** 新建/插入后：如果该行是场次第一镜，把默认参考关闭（调用方已处理显式传值的情况） */
function applySceneFirstLinkDefaultForRow(db, storyboardId, now = new Date().toISOString()) {
  try {
    const sb = db.prepare(
      'SELECT id, episode_scene_id FROM storyboards WHERE id = ? AND deleted_at IS NULL'
    ).get(Number(storyboardId));
    if (!sb || sb.episode_scene_id == null) return false;
    const first = getFirstStoryboardOfScene(db, sb.episode_scene_id);
    if (!first || Number(first.id) !== Number(sb.id)) return false;
    return setLinkTailPrevOff(db, first, now);
  } catch (_) {
    return false;
  }
}

/** 镜组重做后：只有这次新生成的行成为场次第一镜时才关闭，避免误改其他镜组的首镜设置 */
function applySceneFirstLinkDefaultForNewIds(db, episodeSceneId, newIds, now = new Date().toISOString()) {
  try {
    const idSet = newIds instanceof Set ? newIds : new Set(Array.isArray(newIds) ? newIds.map(Number) : []);
    const first = getFirstStoryboardOfScene(db, episodeSceneId);
    if (!first || !idSet.has(Number(first.id))) return false;
    return setLinkTailPrevOff(db, first, now);
  } catch (_) {
    return false;
  }
}

/** 删除场次第一镜后：新的第一镜也按默认关闭处理 */
function resetSceneFirstLinkAfterDelete(db, episodeSceneId, now = new Date().toISOString()) {
  try {
    const first = getFirstStoryboardOfScene(db, episodeSceneId);
    if (!first) return false;
    return setLinkTailPrevOff(db, first, now);
  } catch (_) {
    return false;
  }
}

module.exports = {
  getFirstStoryboardOfScene,
  applySceneFirstLinkDefaultForRow,
  applySceneFirstLinkDefaultForNewIds,
  resetSceneFirstLinkAfterDelete,
};
