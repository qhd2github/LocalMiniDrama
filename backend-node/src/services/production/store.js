const PRODUCTION_FIELDS = new Set([
  'drama_id', 'title', 'premise', 'config_json', 'status', 'current_step', 'deleted_at',
]);

const STEP_FIELDS = new Set([
  'status', 'approval', 'approval_comment', 'approved_at', 'attempt', 'input_hash',
  'output_hash', 'artifact_json', 'task_id', 'error_msg', 'started_at', 'finished_at', 'deleted_at',
]);

function nowIso() {
  return new Date().toISOString();
}

function parseJson(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch (_) {
    return null;
  }
}

function rowToProduction(row) {
  if (!row) return null;
  return {
    id: row.id,
    drama_id: row.drama_id,
    title: row.title,
    premise: row.premise,
    config: parseJson(row.config_json) || {},
    status: row.status,
    current_step: row.current_step ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function rowToStep(row) {
  if (!row) return null;
  return {
    id: row.id,
    production_id: row.production_id,
    episode_id: row.episode_id ?? null,
    step_key: row.step_key,
    status: row.status,
    approval: row.approval,
    approval_comment: row.approval_comment ?? null,
    approved_at: row.approved_at ?? null,
    attempt: Number(row.attempt) || 0,
    input_hash: row.input_hash ?? null,
    output_hash: row.output_hash ?? null,
    artifact: parseJson(row.artifact_json),
    task_id: row.task_id ?? null,
    error_msg: row.error_msg ?? null,
    started_at: row.started_at ?? null,
    finished_at: row.finished_at ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function buildUpdateSet(fields, allowed) {
  const sets = [];
  const params = [];
  for (const [key, value] of Object.entries(fields)) {
    if (!allowed.has(key) || value === undefined) continue;
    sets.push(`${key} = ?`);
    params.push(value);
  }
  if (!sets.length) return null;
  return { sets, params };
}

function insertProduction(db, data) {
  const now = nowIso();
  const info = db.prepare(
    `INSERT INTO productions (drama_id, title, premise, config_json, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    Number(data.drama_id),
    data.title || '',
    data.premise || '',
    JSON.stringify(data.config || {}),
    data.status || 'draft',
    now,
    now
  );
  return Number(info.lastInsertRowid);
}

function getProductionRow(db, id) {
  return rowToProduction(db.prepare('SELECT * FROM productions WHERE id = ? AND deleted_at IS NULL').get(Number(id)));
}

function listProductionRows(db, query = {}) {
  let sql = 'SELECT * FROM productions WHERE deleted_at IS NULL';
  const params = [];
  if (query.drama_id != null && query.drama_id !== '') {
    sql += ' AND drama_id = ?';
    params.push(Number(query.drama_id));
  }
  if (query.status) {
    sql += ' AND status = ?';
    params.push(String(query.status));
  }
  sql += ' ORDER BY id DESC LIMIT ?';
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 50));
  params.push(limit);
  return db.prepare(sql).all(...params).map(rowToProduction);
}

function updateProduction(db, id, fields = {}) {
  const update = buildUpdateSet(fields, PRODUCTION_FIELDS);
  if (!update) return 0;
  update.sets.push('updated_at = ?');
  update.params.push(fields.updated_at !== undefined ? fields.updated_at : nowIso());
  const info = db.prepare(`UPDATE productions SET ${update.sets.join(', ')} WHERE id = ?`).run(...update.params, Number(id));
  return info.changes;
}

function ensureStepRows(db, productionId, stepKeys, episodeId = null) {
  const now = nowIso();
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO production_steps
       (production_id, episode_id, step_key, status, approval, attempt, created_at, updated_at)
     VALUES (?, ?, ?, 'pending', 'auto', 0, ?, ?)`
  );
  for (const key of stepKeys) {
    stmt.run(Number(productionId), episodeId == null ? null : Number(episodeId), key, now, now);
  }
}

function getStepRows(db, productionId) {
  return db.prepare(
    'SELECT * FROM production_steps WHERE production_id = ? AND deleted_at IS NULL ORDER BY id ASC'
  ).all(Number(productionId)).map(rowToStep);
}

function getStepByKey(db, productionId, stepKey, episodeId = null) {
  const row = db.prepare(
    `SELECT * FROM production_steps
     WHERE production_id = ? AND episode_id IS ? AND step_key = ? AND deleted_at IS NULL
     ORDER BY id ASC LIMIT 1`
  ).get(Number(productionId), episodeId == null ? null : Number(episodeId), stepKey);
  return rowToStep(row);
}

function updateStep(db, stepId, fields = {}) {
  const update = buildUpdateSet(fields, STEP_FIELDS);
  if (!update) return 0;
  update.sets.push('updated_at = ?');
  update.params.push(fields.updated_at !== undefined ? fields.updated_at : nowIso());
  const info = db.prepare(`UPDATE production_steps SET ${update.sets.join(', ')} WHERE id = ?`).run(...update.params, Number(stepId));
  return info.changes;
}

function getProductionWithSteps(db, id) {
  const production = getProductionRow(db, id);
  if (!production) return null;
  production.steps = getStepRows(db, id);
  return production;
}

function resetRunningSteps(db, message) {
  const now = nowIso();
  const info = db.prepare(
    `UPDATE production_steps
     SET status = 'pending', error_msg = ?, finished_at = NULL, updated_at = ?
     WHERE status = 'running' AND deleted_at IS NULL`
  ).run(message || '服务重启中断，正在继续', now);
  return info.changes;
}

function listRunningProductionIds(db) {
  return db.prepare(
    "SELECT id FROM productions WHERE status = 'running' AND deleted_at IS NULL ORDER BY id ASC"
  ).all().map((r) => r.id);
}

module.exports = {
  nowIso,
  insertProduction,
  getProductionRow,
  getProductionWithSteps,
  listProductionRows,
  updateProduction,
  ensureStepRows,
  getStepRows,
  getStepByKey,
  updateStep,
  resetRunningSteps,
  listRunningProductionIds,
};
