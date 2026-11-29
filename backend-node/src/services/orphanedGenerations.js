'use strict';

/**
 * 启动时清理上次进程遗留的生成记录（P0）
 *
 * 背景：图片生成是进程内任务（setImmediate + 同步等待 API），视频生成则依赖上游任务轮询。
 * 进程重启后：
 * - `image_generations` 里 pending/processing 的记录永远不会再被推进 → 前端一直显示「生成中」；
 * - `video_generations` 里没有上游任务 ID 的记录同样无法恢复轮询。
 * 这些记录统一标记为 `orphaned`（而不是 failed），前端可以据此提示「服务重启导致中断，请重新生成」，
 * 并直接复用已有的重新生成按钮，不会与真实的生成失败混淆。
 *
 * 有上游任务 ID 的视频记录不在这里处理，由 videoService.resumeProcessingVideoGenerations 继续轮询。
 */

const ORPHANED_IMAGE_MSG = '服务重启导致图片生成中断，请重新生成';
const ORPHANED_VIDEO_MSG = '服务重启导致视频生成中断，请重新生成';

function markOrphanedImages(db, log, now) {
  let rows = [];
  try {
    rows = db
      .prepare(`SELECT id FROM image_generations WHERE status IN ('pending', 'processing') AND deleted_at IS NULL`)
      .all();
  } catch (err) {
    if (log && typeof log.warn === 'function') log.warn('markOrphanedImages: query failed', { error: err.message });
    return 0;
  }
  if (rows.length === 0) return 0;
  const stmt = db.prepare(
    `UPDATE image_generations
        SET status = 'orphaned',
            error_msg = COALESCE(NULLIF(TRIM(error_msg), ''), ?),
            updated_at = ?
      WHERE id = ?`
  );
  for (const row of rows) stmt.run(ORPHANED_IMAGE_MSG, now, row.id);
  return rows.length;
}

function markOrphanedVideos(db, log, now) {
  let rows = [];
  try {
    rows = db
      .prepare(
        `SELECT id FROM video_generations
          WHERE status IN ('pending', 'processing')
            AND deleted_at IS NULL
            AND (provider_task_id IS NULL OR TRIM(provider_task_id) = '')`
      )
      .all();
  } catch (err) {
    if (log && typeof log.warn === 'function') log.warn('markOrphanedVideos: query failed', { error: err.message });
    return 0;
  }
  if (rows.length === 0) return 0;
  const stmt = db.prepare(
    `UPDATE video_generations
        SET status = 'orphaned',
            error_msg = COALESCE(NULLIF(TRIM(error_msg), ''), ?),
            updated_at = ?
      WHERE id = ?`
  );
  for (const row of rows) stmt.run(ORPHANED_VIDEO_MSG, now, row.id);
  return rows.length;
}

/**
 * 标记重启后无法恢复的生成记录。调用方应在 resumeProcessingVideoGenerations 之前调用。
 * @returns {{images:number, videos:number}}
 */
function markOrphanedGenerationsOnStartup(db, log) {
  const now = new Date().toISOString();
  const out = { images: markOrphanedImages(db, log, now), videos: markOrphanedVideos(db, log, now) };
  if ((out.images || out.videos) && log && typeof log.warn === 'function') {
    log.warn('Marked orphaned generations after startup', out);
  }
  return out;
}

/** 该状态是否属于「已中断、需要重新生成」 */
function isOrphanedStatus(status) {
  return String(status || '').toLowerCase() === 'orphaned';
}

module.exports = {
  markOrphanedGenerationsOnStartup,
  isOrphanedStatus,
  ORPHANED_IMAGE_MSG,
  ORPHANED_VIDEO_MSG,
};
