/**
 * 任务进度映射（纯函数，便于单测）
 *
 * 后端约定：`async_tasks.progress`
 * - `number >= 0`：真实/估算百分比（0 表示「在跑但还没百分比」→ 前端画流动条）
 * - `-1`：排队中，没有进度可言 → 前端**不画进度条**，只显示「排队中（前面 N 个任务）」
 * - `null/undefined`：未知
 */

/** 排队中哨兵值（与 backend/src/services/comfyuiProgress.js 的 QUEUED_PROGRESS 一致） */
export const QUEUED_PROGRESS = -1

/**
 * 后端 progress → 前端展示用的百分比
 * @param {number|null|undefined} progress
 * @returns {number|null} 0~100；null = 不显示进度条
 */
export function taskProgressPercent(progress) {
  if (typeof progress !== 'number' || !Number.isFinite(progress)) return null
  if (progress < 0) return null
  return Math.max(0, Math.min(100, Math.round(progress)))
}

/** 是否处于「排队中、无进度」状态 */
export function isQueuedProgress(progress) {
  return typeof progress === 'number' && progress === QUEUED_PROGRESS
}
