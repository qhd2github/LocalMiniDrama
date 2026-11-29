'use strict';

/**
 * ComfyUI 队列 / 进度上报（P1）
 *
 * ComfyUI 不提供「全局百分比」，但 `/queue` 能告诉我们：
 * - 任务还在排队（前面有几个任务）
 * - 还是已经开始执行（`queue_running` 里有它）
 *
 * 长任务（H3 1080p 约 6.5 分钟、SeedVR2 约 46s）期间，把这个信息写进 async_tasks 的
 * message/progress，前端任务面板就能显示「ComfyUI 排队中（前面 3 个）」/「ComfyUI 执行中（已 45s）」，
 * 不再是干等一个「处理中」。进度百分比只是按时间爬坡的粗估（20%→90%），完成时由原流程置为 100。
 */

const taskService = require('./taskService');

/** 同一个任务最多每 5s 查一次 /queue，避免把实例打爆 */
const MIN_INTERVAL_MS = 5000;
/** WebSocket 节点级进度写库节流（比 /queue 频繁，但要保证 UI 顺滑） */
const MIN_PERCENT_INTERVAL_MS = 1200;
const lastReportAt = new Map();
/** 每个任务一个任务：taskId → WebSocket 给出的百分比（0~100） */
const wsPercentByTask = new Map();
const lastPercentAt = new Map();
/** 「排队中、无进度」哨兵值：async_tasks.progress = -1，前端不画进度条 */
const QUEUED_PROGRESS = -1;

/**
 * 判断 prompt 在队列里的位置。
 * `/queue` 条目形如 [number, prompt_id, prompt, extra_data, outputs_to_execute]
 */
function queuePosition(queue, promptId) {
  const id = String(promptId || '').trim();
  if (!id) return { state: 'unknown', ahead: 0 };
  const raw = (queue && queue.raw) || {};
  const running = Array.isArray(raw.running) ? raw.running : [];
  const pending = Array.isArray(raw.pending) ? raw.pending : [];
  const idOf = (entry) => (Array.isArray(entry) && entry.length > 1 && entry[1] != null ? String(entry[1]) : '');
  if (running.some((entry) => idOf(entry) === id)) return { state: 'running', ahead: 0 };
  const idx = pending.findIndex((entry) => idOf(entry) === id);
  if (idx >= 0) return { state: 'pending', ahead: idx, position: idx + 1, pendingTotal: pending.length };
  return { state: 'unknown', ahead: 0 };
}

function progressFor(info, elapsedMs) {
  const elapsedSec = Math.max(0, Math.round((Number(elapsedMs) || 0) / 1000));
  // 排队中没有真实进度 → 哨兵值 -1，前端据此隐藏进度条（只显示「排队中（前面 N 个）」）
  if (info.state === 'pending') return QUEUED_PROGRESS;
  if (info.state === 'running') return Math.min(90, 20 + Math.round(elapsedSec / 5));
  return Math.min(90, 5 + Math.round(elapsedSec / 10));
}

function messageFor(info, elapsedMs) {
  const elapsedSec = Math.max(0, Math.round((Number(elapsedMs) || 0) / 1000));
  const elapsedText = elapsedSec >= 60
    ? `${Math.floor(elapsedSec / 60)}分${elapsedSec % 60}秒`
    : `${elapsedSec}秒`;
  if (info.state === 'pending') {
    const ahead = Number(info.ahead) || 0;
    return ahead > 0 ? `ComfyUI 排队中（前面 ${ahead} 个任务）` : 'ComfyUI 排队中';
  }
  const percent = Math.round(Number(info.percent) || 0);
  if (info.state === 'running') {
    return percent > 0
      ? `ComfyUI 执行中 ${percent}%（已 ${elapsedText}）`
      : `ComfyUI 执行中（已 ${elapsedText}）`;
  }
  return percent > 0
    ? `ComfyUI 生成中 ${percent}%（已 ${elapsedText}）`
    : `ComfyUI 生成中（已 ${elapsedText}）`;
}

/** 该任务当前由 WebSocket 给出的百分比（没有则 0） */
function promptPercentOf(taskId) {
  if (!taskId) return 0;
  return Number(wsPercentByTask.get(String(taskId))) || 0;
}

/**
 * 上报一次进度（内部做了节流，可以放心在轮询循环里每次调用）。
 * @param {object} db
 * @param {object} log
 * @param {{taskId?:string, promptId?:string, config?:object, elapsedMs?:number, force?:boolean}} opts
 * @returns {Promise<{state:string, ahead:number, message:string, progress:number}|null>}
 */
async function reportComfyPromptProgress(db, log, opts = {}) {
  const { taskId, promptId, config, elapsedMs = 0, force = false } = opts;
  if (!db || !taskId) return null;
  const key = String(taskId);
  const now = Date.now();
  if (!force && now - (lastReportAt.get(key) || 0) < MIN_INTERVAL_MS) return null;
  lastReportAt.set(key, now);

  let info = { state: 'unknown', ahead: 0 };
  try {
    const comfy = require('./comfyuiClient');
    const queue = await comfy.getQueue(config);
    info = queuePosition(queue, promptId);
  } catch (e) {
    // 实例抖动/网关错误：退回「生成中（已 xx）」，不影响主流程
    if (log && typeof log.debug === 'function') {
      log.debug('[ComfyUI进度] 查询 /queue 失败，使用时间估算', { error: e.message, task_id: key });
    }
  }

  const message = messageFor({ ...info, percent: Math.max(promptPercentOf(taskId), 0) }, elapsedMs);
  // 排队中：即使 WS 给过百分比也一律回落到 -1（此时还没开始跑，百分比无意义）
  const progress = info.state === 'pending'
    ? QUEUED_PROGRESS
    : Math.max(progressFor(info, elapsedMs), promptPercentOf(taskId));
  try {
    taskService.updateTaskStatus(db, taskId, 'processing', progress, message);
  } catch (_) {
    /* 任务可能已被清理，忽略 */
  }
  return { ...info, message, progress };
}

/**
 * 写入 WebSocket 节点级进度（比时间爬坡准），内部 1.2s 节流。
 * @param {object} db
 * @param {object} log
 * @param {{taskId?:string, percent?:number, elapsedMs?:number, force?:boolean}} opts
 */
function reportComfyPromptPercent(db, log, opts = {}) {
  const { taskId, elapsedMs = 0, force = false, stage = '', step = null } = opts;
  if (!db || !taskId) return null;
  const percent = Math.max(0, Math.min(95, Math.round(Number(opts.percent) || 0)));
  if (percent <= 0) return null;
  const key = String(taskId);
  const previous = wsPercentByTask.get(key) || 0;
  // 百分比严格单调：多采样器工作流可能回退，回退消息直接丢弃（force 也不绕过）
  if (percent <= previous) return null;
  wsPercentByTask.set(key, percent);

  const now = Date.now();
  if (!force && now - (lastPercentAt.get(key) || 0) < MIN_PERCENT_INTERVAL_MS) return null;
  lastPercentAt.set(key, now);

  // 文案带阶段与步数：ComfyUI 采样 4/8（已 2分10秒）
  const elapsedSec = Math.max(0, Math.round((Number(elapsedMs) || 0) / 1000));
  const elapsedText = elapsedSec >= 60 ? `${Math.floor(elapsedSec / 60)}分${elapsedSec % 60}秒` : `${elapsedSec}秒`;
  const stepText = step && step.max > 0 ? ` ${step.value}/${step.max}` : '';
  const message = stage
    ? `ComfyUI ${stage}${stepText}（${percent}%，已 ${elapsedText}）`
    : messageFor({ state: 'running', percent }, elapsedMs);
  try {
    taskService.updateTaskStatus(db, taskId, 'processing', percent, message);
  } catch (_) {
    /* 任务可能已被清理，忽略 */
  }
  return { percent, message };
}

/**
 * 监听 ComfyUI 执行进度（WebSocket）；不支持的运行环境返回 no-op，由 /queue + 时间估算兑现。
 * @returns {{stop:Function, supported:boolean}}
 */
function watchPromptProgress(db, log, opts = {}) {
  const { config, promptId, taskId, elapsedBaseMs = 0 } = opts;
  if (!config || !promptId || !taskId) return { stop() {}, supported: false };
  const startedAt = Date.now() - Math.max(0, Number(elapsedBaseMs) || 0);
  const wsProgress = require('./comfyuiWsProgress');
  return wsProgress.startPromptProgressWatch(config, promptId, {
    log,
    onPercent: ({ percent, stage, step }) => {
      reportComfyPromptPercent(db, log, { taskId, percent, stage, step, elapsedMs: Date.now() - startedAt });
    },
  });
}

/** 任务结束后清掉节流/缓存记录，避免 Map 无限增长 */
function forgetComfyProgress(taskId) {
  if (!taskId) return;
  const key = String(taskId);
  lastReportAt.delete(key);
  lastPercentAt.delete(key);
  wsPercentByTask.delete(key);
}

module.exports = {
  MIN_INTERVAL_MS,
  QUEUED_PROGRESS,
  MIN_PERCENT_INTERVAL_MS,
  queuePosition,
  progressFor,
  messageFor,
  promptPercentOf,
  reportComfyPromptProgress,
  reportComfyPromptPercent,
  watchPromptProgress,
  forgetComfyProgress,
};
