function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 轮询 async_tasks，直到任务完成或失败。
 * 生产步骤里的耗时生成（剧本/分镜/图/视频）都先把任务交给现有 service，
 * 再由这里等待；任务进度与恢复仍以 async_tasks 为准。
 */
async function waitForTask(db, taskId, options = {}) {
  const taskService = options.taskService || require('../taskService');
  const intervalMs = Math.max(1, Number(options.intervalMs) || 1000);
  const timeoutMs = Math.max(1, Number(options.timeoutMs) || 30 * 60 * 1000);
  const startedAt = Date.now();

  while (true) {
    const task = taskService.getTask(db, taskId);
    if (!task) throw new Error(`异步任务不存在：${taskId}`);
    if (task.status === 'completed') return task;
    if (task.status === 'failed') {
      throw new Error(task.error || task.message || '异步任务失败');
    }
    if (typeof options.shouldStop === 'function' && options.shouldStop()) {
      throw new Error('制片单已取消');
    }
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(`等待任务超时：${taskId}`);
    }
    await sleep(intervalMs);
  }
}

module.exports = { waitForTask, sleep };
