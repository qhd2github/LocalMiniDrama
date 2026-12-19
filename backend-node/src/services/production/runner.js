const store = require('./store');
const { resolveGateMode } = require('./gates');
const { sha256 } = require('./hash');
const { waitForTask } = require('./waitForTask');
const { computeStepOutputHash, buildStepArtifact } = require('./outputs');

/**
 * 当前进程内正在推进的制片单。用于阻止重复 run；重启后的恢复见 recoverInterruptedProductions。
 */
const activeRuns = new Set();

function isProductionRunning(productionId) {
  return activeRuns.has(Number(productionId));
}

function buildContext({ db, log, production, step, options }) {
  return {
    db,
    log,
    production,
    config: production.config || {},
    step,
    runtime: {
      pollIntervalMs: options.pollIntervalMs ?? 1000,
      timeoutMs: options.taskTimeoutMs ?? 30 * 60 * 1000,
    },
    setTaskId(taskId) {
      if (!taskId) return;
      store.updateStep(db, step.id, { task_id: String(taskId) });
    },
    waitForTask(taskId, opts = {}) {
      return waitForTask(db, taskId, {
        intervalMs: opts.intervalMs ?? options.pollIntervalMs ?? 1000,
        timeoutMs: opts.timeoutMs ?? options.taskTimeoutMs ?? 30 * 60 * 1000,
        shouldStop: opts.shouldStop,
      });
    },
  };
}

async function computeInputHash(def, ctx) {
  if (typeof def.getInputHash !== 'function') return null;
  const value = await def.getInputHash(ctx);
  if (value == null) return null;
  return typeof value === 'string' ? value : sha256(value);
}

function errorMessage(err) {
  if (!err) return '未知错误';
  return err.message || String(err);
}

async function runProductionSteps(db, log, productionId, options = {}) {
  const id = Number(productionId);
  const stepDefs = options.registry || require('./registry').getDefaultRegistry();
  let production = store.getProductionRow(db, id);
  if (!production) {
    return { production_id: id, status: 'failed', error: '制片单不存在' };
  }

  store.ensureStepRows(db, id, stepDefs.map((d) => d.key), null);
  store.updateProduction(db, id, { status: 'running', updated_at: store.nowIso() });

  for (const def of stepDefs) {
    production = store.getProductionRow(db, id);
    if (!production) return { production_id: id, status: 'failed', error: '制片单不存在' };
    if (production.status === 'cancelled') return { production_id: id, status: 'cancelled' };

    let step = store.getStepByKey(db, id, def.key, null);
    if (!step) {
      store.ensureStepRows(db, id, [def.key], null);
      step = store.getStepByKey(db, id, def.key, null);
    }
    if (!step) throw new Error(`制片单步骤记录不存在：${def.key}`);

    if (Array.isArray(def.dependsOn)) {
      for (const depKey of def.dependsOn) {
        const dep = store.getStepByKey(db, id, depKey, null);
        if (!dep || dep.status !== 'succeeded') {
          const now = store.nowIso();
          store.updateStep(db, step.id, {
            status: 'failed',
            error_msg: `依赖步骤「${depKey}」尚未完成`,
            finished_at: now,
            updated_at: now,
          });
          store.updateProduction(db, id, { status: 'failed', current_step: def.key, updated_at: now });
          return { production_id: id, status: 'failed', step_key: def.key, error: `依赖步骤「${depKey}」尚未完成` };
        }
      }
    }

    const gateMode = resolveGateMode(production.config, def);
    const ctx = buildContext({ db, log, production, step, options });
    const inputHash = await computeInputHash(def, ctx);

    // 输入变化：已成功的步骤要重新执行，旧审批一起作废
    if (inputHash && step.input_hash && step.input_hash !== inputHash && step.status === 'succeeded') {
      store.updateStep(db, step.id, {
        status: 'pending',
        approval: 'auto',
        approval_comment: null,
        approved_at: null,
        error_msg: null,
        finished_at: null,
        task_id: null,
        updated_at: store.nowIso(),
      });
      log.info('Production step invalidated', { production_id: id, step_key: def.key });
      step = store.getStepByKey(db, id, def.key, null);
    }

    // 产出内容指纹：审批后剧本被外部编辑或重新生成时，使旧审批失效。
    // 约定：getOutputHash 返回 null 表示输出已丢失；只要步骤是 succeeded 就必须有有效输出。
    if (step.status === 'succeeded' && typeof def.getOutputHash === 'function') {
      const output = computeStepOutputHash(def, ctx);
      if (output.hash == null) {
        const now = store.nowIso();
        const message = '步骤输出内容不存在或已被删除，请重新运行该步骤';
        store.updateStep(db, step.id, {
          status: 'failed',
          approval: 'auto',
          approval_comment: null,
          approved_at: null,
          output_hash: null,
          error_msg: message,
          finished_at: now,
          updated_at: now,
        });
        store.updateProduction(db, id, { status: 'failed', current_step: def.key, updated_at: now });
        log.error('Production output missing', { production_id: id, step_key: def.key });
        return { production_id: id, status: 'failed', step_key: def.key, error: message };
      }

      if (output.hash !== (step.output_hash ?? null)) {
        const now = store.nowIso();
        const updates = { output_hash: output.hash, updated_at: now };
        if (typeof def.buildArtifact === 'function') {
          try {
            const built = buildStepArtifact(def, ctx);
            updates.artifact_json = built.artifact == null ? null : JSON.stringify(built.artifact);
          } catch (err) {
            log.warn('Production artifact refresh failed', {
              production_id: id,
              step_key: def.key,
              error: errorMessage(err),
            });
          }
        }
        if (gateMode === 'review' && step.approval === 'approved') {
          updates.approval = 'pending';
          updates.approval_comment = null;
          updates.approved_at = null;
        }
        store.updateStep(db, step.id, updates);
        log.info('Production step output changed', { production_id: id, step_key: def.key });
        step = store.getStepByKey(db, id, def.key, null);
      }
    }

    // 已成功：检查审批门后跳过
    if (step.status === 'succeeded') {
      if (gateMode === 'review' && step.approval !== 'approved') {
        if (step.approval !== 'pending' && step.approval !== 'rejected') {
          store.updateStep(db, step.id, { approval: 'pending', updated_at: store.nowIso() });
        }
        store.updateProduction(db, id, { status: 'waiting_approval', current_step: def.key, updated_at: store.nowIso() });
        return { production_id: id, status: 'waiting_approval', step_key: def.key };
      }
      continue;
    }

    // 理论上运行中的步骤不会在同进程再次进入；上层已恢复或标记，这里做一次兜底
    if (step.status === 'running') {
      store.updateStep(db, step.id, { status: 'pending', updated_at: store.nowIso() });
      step = store.getStepByKey(db, id, def.key, null);
    }

    const startedAt = store.nowIso();
    store.updateStep(db, step.id, {
      status: 'running',
      approval: 'auto',
      approval_comment: null,
      approved_at: null,
      attempt: (Number(step.attempt) || 0) + 1,
      input_hash: inputHash || step.input_hash || null,
      error_msg: null,
      started_at: startedAt,
      finished_at: null,
      updated_at: startedAt,
    });
    store.updateProduction(db, id, { status: 'running', current_step: def.key, updated_at: startedAt });
    log.info('Production step started', {
      production_id: id,
      step_key: def.key,
      attempt: (Number(step.attempt) || 0) + 1,
    });

    try {
      const artifact = await def.run(ctx);
      const output = computeStepOutputHash(def, ctx);
      if (output.hasHook && output.hash == null) {
        throw new Error('步骤执行完成但没有生成可用的输出内容');
      }
      const finishedAt = store.nowIso();
      store.updateStep(db, step.id, {
        status: 'succeeded',
        output_hash: output.hasHook ? output.hash : null,
        artifact_json: artifact == null ? null : JSON.stringify(artifact),
        error_msg: null,
        finished_at: finishedAt,
        updated_at: finishedAt,
      });

      if (gateMode === 'review') {
        store.updateStep(db, step.id, { approval: 'pending', updated_at: finishedAt });
        store.updateProduction(db, id, { status: 'waiting_approval', current_step: def.key, updated_at: finishedAt });
        log.info('Production waiting for approval', { production_id: id, step_key: def.key });
        return { production_id: id, status: 'waiting_approval', step_key: def.key };
      }

      log.info('Production step succeeded', { production_id: id, step_key: def.key });
    } catch (err) {
      const finishedAt = store.nowIso();
      const message = errorMessage(err);
      store.updateStep(db, step.id, {
        status: 'failed',
        error_msg: message,
        finished_at: finishedAt,
        updated_at: finishedAt,
      });
      store.updateProduction(db, id, { status: 'failed', current_step: def.key, updated_at: finishedAt });
      log.error('Production step failed', { production_id: id, step_key: def.key, error: message });
      return { production_id: id, status: 'failed', step_key: def.key, error: message };
    }
  }

  const finishedAt = store.nowIso();
  store.updateProduction(db, id, { status: 'completed', current_step: null, updated_at: finishedAt });
  log.info('Production completed', { production_id: id });
  return { production_id: id, status: 'completed' };
}

async function runProductionInternal(db, log, productionId, options = {}) {
  try {
    return await runProductionSteps(db, log, productionId, options);
  } catch (err) {
    const message = errorMessage(err);
    try {
      store.updateProduction(db, Number(productionId), { status: 'failed', updated_at: store.nowIso() });
    } catch (_) {
      /* 数据库本身不可用时只记录日志 */
    }
    log.error('Production run crashed', { production_id: Number(productionId), error: message });
    return { production_id: Number(productionId), status: 'failed', error: message };
  }
}

/**
 * 同步等待一次运行结束（供脚本、测试和需要直接驱动时使用）。
 * HTTP 接口使用 scheduleProductionRun，不阻塞请求。
 */
async function runProduction(db, log, productionId, options = {}) {
  const id = Number(productionId);
  if (activeRuns.has(id)) {
    return { production_id: id, status: 'running', already_running: true };
  }
  activeRuns.add(id);
  try {
    return await runProductionInternal(db, log, id, options);
  } finally {
    activeRuns.delete(id);
  }
}

/**
 * 在后台推进制片单。调用方需先完成状态校验与此处所需的状态写入。
 * 返回是否成功取得执行权；已在此进程中运行则返回 false。
 */
function scheduleProductionRun(db, log, productionId, options = {}) {
  const id = Number(productionId);
  if (activeRuns.has(id)) return { scheduled: false, reason: 'already_running' };
  activeRuns.add(id);
  setImmediate(() => {
    runProductionInternal(db, log, id, options)
      .catch((err) => {
        log.error('Production background run failed', { production_id: id, error: errorMessage(err) });
      })
      .finally(() => {
        activeRuns.delete(id);
      });
  });
  return { scheduled: true };
}

/**
 * 服务重启时：中断的 running 步骤回到 pending，running 状态的制片单自动续跑。
 * 注意调用顺序必须晚于 taskService.failOrphanedAsyncTasksOnStartup，
 * 这样旧进程中遗留的异步任务先被标记失败，再由步骤重新发起。
 */
function recoverInterruptedProductions(db, log, options = {}) {
  const resetCount = store.resetRunningSteps(db);
  const ids = store.listRunningProductionIds(db);
  for (const id of ids) {
    log.info('Recovering interrupted production', { production_id: id });
    scheduleProductionRun(db, log, id, options);
  }
  return { reset_steps: resetCount, resumed_productions: ids.length };
}

module.exports = {
  runProduction,
  scheduleProductionRun,
  recoverInterruptedProductions,
  isProductionRunning,
};
