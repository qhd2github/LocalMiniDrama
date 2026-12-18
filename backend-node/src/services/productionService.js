const dramaService = require('./dramaService');
const store = require('./production/store');
const runner = require('./production/runner');
const { getDefaultRegistry } = require('./production/registry');
const { resolveGateMode } = require('./production/gates');
const { ProductionError } = require('./production/errors');
const { computeStepOutputHash, buildStepArtifact } = require('./production/outputs');

const GATE_MODES = new Set(['auto', 'review']);
const AUDIO_POLICIES = new Set(['native', 'tts', 'native+tts', 'narration']);

function optionalString(value) {
  if (value == null) return null;
  const str = String(value).trim();
  return str || null;
}

function optionalPositiveNumber(value, field) {
  if (value == null || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    throw new ProductionError('BAD_REQUEST', `${field} 必须为正数`, 400);
  }
  return num;
}

function optionalBoolean(value, field, defaultValue = false) {
  if (value == null || value === '') return defaultValue;
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === '1' || value === 'true') return true;
  if (value === 0 || value === '0' || value === 'false') return false;
  throw new ProductionError('BAD_REQUEST', `${field} 必须为 true 或 false`, 400);
}

function normalizeStoryboardConfig(input, targetDurationSec, models) {
  const raw = input.storyboard == null ? {} : input.storyboard;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ProductionError('BAD_REQUEST', 'config.storyboard 必须为对象', 400);
  }

  let count = null;
  if (raw.count != null && raw.count !== '') {
    const num = Number(raw.count);
    if (!Number.isInteger(num) || num < 1 || num > 200) {
      throw new ProductionError('BAD_REQUEST', 'config.storyboard.count 必须为 1–200 的整数', 400);
    }
    count = num;
  }

  const videoDuration = optionalPositiveNumber(
    raw.video_duration,
    'config.storyboard.video_duration'
  ) ?? targetDurationSec;
  const includeNarration = optionalBoolean(
    raw.include_narration,
    'config.storyboard.include_narration'
  );
  const universalOmni = optionalBoolean(
    raw.universal_omni ?? raw.universal_omni_storyboard,
    'config.storyboard.universal_omni'
  );
  const model = optionalString(raw.model) || optionalString(models && models.storyboard);

  return {
    count,
    video_duration: videoDuration,
    include_narration: includeNarration,
    universal_omni: universalOmni,
    model,
  };
}

function normalizeConfig(input) {
  if (input == null) input = {};
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new ProductionError('BAD_REQUEST', 'config 必须为对象', 400);
  }

  const episodeCount = input.episode_count == null ? 1 : Number(input.episode_count);
  if (!Number.isInteger(episodeCount) || episodeCount < 1) {
    throw new ProductionError('BAD_REQUEST', 'episode_count 必须为正整数', 400);
  }
  if (episodeCount !== 1) {
    throw new ProductionError('BAD_REQUEST', '当前阶段仅支持单集生成，episode_count 只能为 1', 400);
  }

  let gates = {};
  if (input.gates != null) {
    if (typeof input.gates !== 'object' || Array.isArray(input.gates)) {
      throw new ProductionError('BAD_REQUEST', 'config.gates 必须为对象', 400);
    }
    for (const [key, value] of Object.entries(input.gates)) {
      if (!GATE_MODES.has(value)) {
        throw new ProductionError('BAD_REQUEST', `config.gates.${key} 只能是 auto 或 review`, 400);
      }
      gates[key] = value;
    }
  }

  const audioPolicy = input.audio_policy == null ? 'native' : String(input.audio_policy);
  if (!AUDIO_POLICIES.has(audioPolicy)) {
    throw new ProductionError('BAD_REQUEST', 'config.audio_policy 只能是 native / tts / native+tts / narration', 400);
  }

  let models = {};
  if (input.models != null) {
    if (typeof input.models !== 'object' || Array.isArray(input.models)) {
      throw new ProductionError('BAD_REQUEST', 'config.models 必须为对象', 400);
    }
    models = input.models;
  }
  const targetDurationSec = optionalPositiveNumber(input.target_duration_sec, 'config.target_duration_sec');
  const storyboard = normalizeStoryboardConfig(input, targetDurationSec, models);

  return {
    genre: optionalString(input.genre),
    style: optionalString(input.style),
    episode_count: episodeCount,
    target_duration_sec: targetDurationSec,
    aspect_ratio: optionalString(input.aspect_ratio) || '16:9',
    models,
    storyboard,
    gates,
    audio_policy: audioPolicy,
  };
}

function deriveTitle(premise) {
  const firstLine = String(premise || '').split(/\r?\n/).map((s) => s.trim()).find(Boolean) || '';
  const title = firstLine.slice(0, 24).trim();
  return title || '未命名短剧';
}

function stepsForView(db, production, registry) {
  const defs = new Map((registry || []).map((def) => [def.key, def]));
  return (production.steps || []).map((step) => {
    const def = defs.get(step.step_key) || { key: step.step_key };
    const gateMode = resolveGateMode(production.config, def);
    const approvalRequired = gateMode === 'review';
    let outputDrift = false;
    if (step.status === 'succeeded' && typeof def.getOutputHash === 'function') {
      try {
        const output = computeStepOutputHash(def, {
          db,
          production,
          config: production.config || {},
          step,
        });
        outputDrift = output.hash !== (step.output_hash ?? null);
      } catch (_) {
        outputDrift = true;
      }
    }
    return {
      id: step.id,
      step_key: step.step_key,
      label: def.label || step.step_key,
      status: step.status,
      approval: step.approval,
      approval_required: approvalRequired,
      approval_stale: approvalRequired && step.approval === 'approved' && outputDrift,
      awaiting_approval: approvalRequired && step.status === 'succeeded' && (step.approval !== 'approved' || outputDrift),
      approval_comment: step.approval_comment,
      approved_at: step.approved_at,
      attempt: step.attempt,
      input_hash: step.input_hash,
      output_hash: step.output_hash,
      output_drift: outputDrift,
      artifact: step.artifact,
      task_id: step.task_id,
      error_msg: step.error_msg,
      started_at: step.started_at,
      finished_at: step.finished_at,
      created_at: step.created_at,
      updated_at: step.updated_at,
    };
  });
}

function episodesForProduction(db, dramaId) {
  return db.prepare(
    `SELECT id, episode_number, title,
            LENGTH(COALESCE(script_content, '')) AS script_chars,
            status, updated_at
     FROM episodes
     WHERE drama_id = ? AND deleted_at IS NULL
     ORDER BY episode_number ASC, id ASC`
  ).all(Number(dramaId)).map((row) => ({
    id: row.id,
    episode_number: row.episode_number,
    title: row.title,
    script_chars: Number(row.script_chars) || 0,
    status: row.status,
    updated_at: row.updated_at,
  }));
}

function toProductionView(db, production, registry) {
  if (!production) return null;
  const steps = stepsForView(db, production, registry);
  return {
    id: production.id,
    production_id: production.id,
    drama_id: production.drama_id,
    title: production.title,
    premise: production.premise,
    status: production.status,
    current_step: production.current_step,
    config: production.config,
    episodes: episodesForProduction(db, production.drama_id),
    has_drift: steps.some((step) => step.output_drift),
    steps,
    created_at: production.created_at,
    updated_at: production.updated_at,
  };
}

function getProduction(db, id, registry = null) {
  const production = store.getProductionWithSteps(db, id);
  if (!production) return null;
  return toProductionView(db, production, registry || getDefaultRegistry());
}

function listProductions(db, query = {}) {
  return store.listProductionRows(db, query).map((production) => ({
    ...production,
    production_id: production.id,
  }));
}

function createProduction(db, log, body = {}, options = {}) {
  const premise = optionalString(body.premise ?? body.outline);
  if (!premise) {
    throw new ProductionError('BAD_REQUEST', '请提供故事梗概（premise）', 400);
  }
  const config = normalizeConfig(body.config);
  const title = optionalString(body.title) || deriveTitle(premise);
  const registry = options.registry || getDefaultRegistry();
  const stepDefs = Array.isArray(registry) ? registry : [];

  const create = db.transaction(() => {
    const drama = dramaService.createDrama(db, log, {
      title,
      description: premise,
      genre: config.genre,
      style: config.style || undefined,
    });
    if (!drama) throw new Error('创建短剧项目失败');
    const productionId = store.insertProduction(db, {
      drama_id: drama.id,
      title,
      premise,
      config,
      status: 'draft',
    });
    store.ensureStepRows(db, productionId, stepDefs.map((def) => def.key), null);
    return productionId;
  });

  const productionId = create();
  const autoStart = options.autoStart !== undefined ? !!options.autoStart : body.auto_start !== false;
  if (autoStart) {
    startProduction(db, log, productionId, options);
  }
  return getProduction(db, productionId, registry);
}

function startProduction(db, log, productionId, options = {}) {
  const id = Number(productionId);
  const production = store.getProductionRow(db, id);
  if (!production) throw new ProductionError('NOT_FOUND', '制片单不存在', 404);

  if (runner.isProductionRunning(id)) return getProduction(db, id, options.registry);
  if (production.status === 'waiting_approval') return getProduction(db, id, options.registry);
  if (production.status === 'cancelled') {
    throw new ProductionError('CONFLICT', '制片单已取消，无法继续运行', 409);
  }

  store.updateProduction(db, id, { status: 'running', updated_at: store.nowIso() });
  runner.scheduleProductionRun(db, log, id, options);
  return getProduction(db, id, options.registry);
}

function decideStep(db, log, productionId, stepKey, decision, body = {}, options = {}) {
  const id = Number(productionId);
  const production = store.getProductionRow(db, id);
  if (!production) throw new ProductionError('NOT_FOUND', '制片单不存在', 404);
  const step = store.getStepByKey(db, id, stepKey, null);
  if (!step) throw new ProductionError('NOT_FOUND', `步骤不存在：${stepKey}`, 404);
  if (step.status !== 'succeeded') {
    throw new ProductionError('CONFLICT', `步骤「${stepKey}」尚未生成完成，无法确认`, 409);
  }

  const registry = options.registry || getDefaultRegistry();
  const def = (registry || []).find((item) => item.key === stepKey) || { key: stepKey };
  if (resolveGateMode(production.config, def) !== 'review') {
    throw new ProductionError('CONFLICT', `步骤「${stepKey}」当前无需人工确认`, 409);
  }

  const expected = body.expectedInputHash ?? body.expected_input_hash;
  if (expected != null && String(expected) !== '' && String(expected) !== String(step.input_hash || '')) {
    throw new ProductionError('CONFLICT', '步骤内容已更新，请刷新后重新确认', 409, {
      current_input_hash: step.input_hash || null,
      expected_input_hash: String(expected),
    });
  }

  // 把审批绑定到当前输出内容；外部编辑或重新生成会造成输出指纹变化。
  // 没有变化且已批准时保持幂等；有变化则重新绑定到当前内容（需要显式再次 approve）。
  const stepUpdates = {};
  if (typeof def.getOutputHash === 'function') {
    const outputCtx = { db, log, production, config: production.config || {}, step };
    let output;
    try {
      output = computeStepOutputHash(def, outputCtx);
    } catch (err) {
      throw new ProductionError('CONFLICT', `读取步骤「${stepKey}」输出失败：${err.message}`, 409);
    }
    if (decision === 'approve' && output.hash == null) {
      throw new ProductionError('CONFLICT', `步骤「${stepKey}」的输出内容不存在或已被删除，无法确认`, 409);
    }
    stepUpdates.output_hash = output.hash;
    if (typeof def.buildArtifact === 'function') {
      try {
        const built = buildStepArtifact(def, outputCtx);
        stepUpdates.artifact_json = built.artifact == null ? null : JSON.stringify(built.artifact);
      } catch (err) {
        if (log && typeof log.warn === 'function') {
          log.warn('Refresh step artifact failed', {
            production_id: id,
            step_key: stepKey,
            error: err.message,
          });
        }
      }
    }
    const outputDrift = output.hash !== (step.output_hash ?? null);
    if (decision === 'approve' && step.approval === 'approved' && !outputDrift) {
      return getProduction(db, id, options.registry);
    }
  } else if (decision === 'approve' && step.approval === 'approved') {
    return getProduction(db, id, options.registry);
  }

  const now = store.nowIso();
  if (decision === 'approve') {
    store.updateStep(db, step.id, {
      ...stepUpdates,
      approval: 'approved',
      approval_comment: body.comment != null ? String(body.comment) : null,
      approved_at: now,
      updated_at: now,
    });
    store.updateProduction(db, id, { status: 'running', current_step: stepKey, updated_at: now });
    runner.scheduleProductionRun(db, log, id, options);
  } else {
    store.updateStep(db, step.id, {
      ...stepUpdates,
      approval: 'rejected',
      approval_comment: body.comment != null ? String(body.comment) : null,
      approved_at: now,
      updated_at: now,
    });
    store.updateProduction(db, id, { status: 'waiting_approval', current_step: stepKey, updated_at: now });
  }

  return getProduction(db, id, options.registry);
}

function approveStep(db, log, productionId, stepKey, body = {}, options = {}) {
  return decideStep(db, log, productionId, stepKey, 'approve', body, options);
}

function rejectStep(db, log, productionId, stepKey, body = {}, options = {}) {
  return decideStep(db, log, productionId, stepKey, 'reject', body, options);
}

function recoverOnStartup(db, log, options = {}) {
  try {
    return runner.recoverInterruptedProductions(db, log, options);
  } catch (err) {
    if (log && typeof log.warn === 'function') {
      log.warn('Recover productions failed', { error: err.message });
    }
    return { reset_steps: 0, resumed_productions: 0 };
  }
}

module.exports = {
  ProductionError,
  normalizeConfig,
  createProduction,
  getProduction,
  listProductions,
  startProduction,
  approveStep,
  rejectStep,
  recoverOnStartup,
};
